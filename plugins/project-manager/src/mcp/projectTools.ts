import { api } from '../api';
import { useProjectStore } from '../stores/project';
import { useSettingsStore } from '../stores/settings';
import { useWorkspaceEditorStore } from '../stores/workspaceEditor';
import type { Project, ProjectGroup, ProjectQuickCommand } from '../types';
import { flushPendingSave, getPersistenceState } from '../utils/persistence';
import { buildJavaPresetCommands, getProjectCommandRunId, getRunnableProjectScripts, isWindowsPlatform } from '../utils/projectCommands';
import { createProjectId } from '../utils/projectId';
import { resolveProjectQuickCommands } from '../utils/projectQuickCommands';
import { normalizeProjectTags } from '../utils/projectTags';
import { projectSearchTerms, rankProjects } from '../utils/projectSearch';
import { MAX_PROJECT_DEPTH, projectFolderName } from '../utils/projectTree';
import { isRunSessionActive } from '../utils/runSession';
import { detectPathPlatform, joinAbsolutePath, normalizeComparablePath, pathsEqual, relativePathUnder } from '../utils/workspacePath';

type Input = Record<string, unknown>;
type Tool = (input: unknown) => Promise<unknown>;
type Host = { registerTool?: (name: string, handler: Tool) => void };

// 宿主对 Schema 的校验程度不同，写操作仍须在插件内校验。
class InputError extends Error {}

function check(value: unknown, message: string): asserts value {
  if (!value) throw new InputError(message);
}

function object(value: unknown): asserts value is Input {
  check(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype, '参数必须是普通对象');
}

function fields(value: unknown, allowed: string[]): asserts value is Input {
  object(value);
  check(Object.keys(value).every(key => allowed.includes(key)), `仅允许字段 ${allowed.join(', ')}`);
}

function text(value: unknown, field: string): string {
  check(typeof value === 'string' && value.trim() && !value.includes('\0'), `${field} 必须是非空字符串`);
  return value.trim();
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  check(typeof value === 'string' && !value.includes('\0'), `${field} 必须是字符串`);
  const trimmed = value.trim();
  return trimmed || undefined;
}

function projectById(value: unknown) {
  const id = text(value, 'id');
  const project = useProjectStore().projects.find(p => p.id === id);
  check(project, '项目不存在');
  return project;
}

// 只暴露管理所需字段。配置中还包含服务密钥、环境变量、备忘录及命令正文。
function summary({ id, name, path, type, parentId, groupId, editorId, tags, favorite, pinned }: Project) {
  return { id, name, path, type, parentId, groupId, editorId, tags: tags?.slice(), favorite, pinned };
}

function commands(project: Project) {
  return {
    scripts: [...getRunnableProjectScripts(project)],
    customCommands: (project.customCommands ?? []).map(({ id, name, builtinId }) => ({ id, name, builtinId })),
    quickCommands: resolveProjectQuickCommands(project),
  };
}

function list(input: Input) {
  fields(input, ['query', 'groupId']);
  const query = optionalText(input.query, 'query');
  const group = optionalText(input.groupId, 'groupId');
  const store = useProjectStore();
  const candidates = group ? store.projects.filter(p => p.groupId === group) : store.projects;
  const projects = query ? rankProjects(candidates, store.searchIndex, projectSearchTerms(query)) : candidates;
  const editors = (useSettingsStore().settings.editors ?? []).map(({ id, name }) => ({ id, name }));
  return { projects: projects.map(summary), editors };
}

function get(input: Input) {
  fields(input, ['id']);
  const p = projectById(input.id);
  return { ...summary(p), description: p.description, buildTool: p.buildTool, packageManager: p.packageManager,
    childIds: useProjectStore().getChildren(p.id).map(child => child.id), ...commands(p) };
}

function requireIdle(ids: string[]) {
  const store = useProjectStore();
  check(!ids.some(id => store.runningProjectCount[id]) && !Object.values(store.runSessions).some(
    session => ids.includes(session.projectId) && isRunSessionActive(session.status)), '项目存在运行中的任务');
  check(!useWorkspaceEditorStore().hasDirtyDocuments(ids), '项目存在未保存的文档');
}

function requireCommandIdle(projectId: string, commandId: string) {
  const store = useProjectStore();
  const commandKey = getProjectCommandRunId(projectId, 'custom', commandId);
  const active = store.runningStatus[commandKey]
    || Object.values(store.runSessions).some(
      session => session.commandKey === commandKey && isRunSessionActive(session.status),
    );
  check(!active, '该命令正在运行，请先停止后再修改或删除');
}

function normalizeDirectoryPath(raw: string, windows: boolean): string {
  if (windows) {
    return /^[a-z]:[\\/]$/i.test(raw) ? raw : raw.replace(/[\\/]+$/, '');
  }
  return raw === '/' ? raw : raw.replace(/\/+$/, '');
}

async function directory(value: unknown) {
  const path = text(value, 'path');
  const windows = detectPathPlatform() === 'win32';
  check((windows ? /^[a-z]:[\\/]/i : /^\/(?!\/)/).test(path)
    && !/(^|[\\/])\.{1,2}([\\/]|$)/.test(path) && !/[\\/]{2}/.test(path), '请提供规范的本地绝对路径');
  const normalized = normalizeDirectoryPath(path, windows);
  const stat = await api.workspaceStat(normalized, '').catch(() => null);
  check(stat?.isDirectory, '目录不存在或不可访问');
  return normalized;
}

function validateMove(project: Project, path: string) {
  const store = useProjectStore();
  const descendants = store.collectDescendantIds(project.id);
  requireIdle([project.id, ...descendants]);
  const paths = new Set<string>();
  for (const p of store.projects) {
    check(p.id === project.id || !pathsEqual(p.path, path), '该目录已登记');
    const relative = descendants.has(p.id) ? relativePathUnder(project.path, p.path) : null;
    const next = p.id === project.id ? path : relative ? joinAbsolutePath(path, relative) : p.path;
    const key = normalizeComparablePath(next);
    check(!paths.has(key), '路径变更后存在重复项目');
    paths.add(key);
  }
}

function editFields(project: Project, input: Input, adding: boolean) {
  const store = useProjectStore();
  if ('name' in input) project.name = text(input.name, 'name');
  if ('description' in input) {
    check(typeof input.description === 'string', 'description 必须是字符串');
    project.description = input.description;
  }
  if ('tags' in input) {
    check(Array.isArray(input.tags) && input.tags.every(tag => typeof tag === 'string'), 'tags 必须是字符串数组');
    project.tags = normalizeProjectTags(input.tags);
  }
  if ('favorite' in input) {
    check(typeof input.favorite === 'boolean', 'favorite 必须是布尔值');
    project.favorite = input.favorite;
  }
  if ('pinned' in input) check(typeof input.pinned === 'boolean', 'pinned 必须是布尔值');
  for (const key of ['groupId', 'parentId', 'editorId'] as const) {
    if (!(key in input)) continue;
    const id = !adding && input[key] === null ? undefined : text(input[key], key);
    if (id && key === 'groupId') check(store.projectGroups.some(g => g.id === id), '分组不存在');
    if (id && key === 'editorId') check(useSettingsStore().settings.editors?.some(e => e.id === id), '编辑器不存在');
    if (id && key === 'parentId') {
      projectById(id);
      const descendants = store.collectDescendantIds(project.id);
      check(id !== project.id && !descendants.has(id), '父子项目不能形成循环');
      const depth = store.getProjectDepth(project.id);
      const height = Math.max(0, ...Array.from(descendants, child => store.getProjectDepth(child) - depth));
      check(store.getProjectDepth(id) + 1 + height <= MAX_PROJECT_DEPTH, '超出项目层级限制');
    }
    project[key] = id;
  }
}

async function saveProject(input: Input, adding: boolean) {
  fields(input, [...(adding ? [] : ['id']), 'name', 'path', 'description', 'tags', 'favorite', 'pinned', 'parentId', 'groupId', 'editorId']);
  const store = useProjectStore();
  let project: Project;
  if (adding) {
    const path = await directory(input.path);
    const info = await api.scanProject(path).catch(() => null);
    check(info, '项目扫描失败，请检查项目配置');
    check(!store.projects.some(p => pathsEqual(p.path, path)), '该目录已登记');
    project = { id: createProjectId(), name: info.name || projectFolderName(path), path, type: 'other' };
    if (info.projectType === 'node') {
      project.type = 'node';
      project.packageManager = info.packageManager || 'npm';
      project.scripts = info.scripts;
    } else if (info.projectType === 'java' && info.buildTool) {
      project.type = 'java';
      project.buildTool = info.buildTool;
      project.hasWrapper = !!info.hasWrapper;
      project.springBootModule = info.springBootModule;
      project.customCommands = buildJavaPresetCommands(info.buildTool, !!info.hasWrapper, isWindowsPlatform(), createProjectId, info.springBootModule);
    }
  } else {
    check(Object.keys(input).some(key => key !== 'id'), '请指定要修改的字段');
    const path = 'path' in input ? await directory(input.path) : undefined;
    project = { ...projectById(input.id) };
    if (path && !pathsEqual(path, project.path)) {
      validateMove(project, path);
      project.path = path;
    }
  }
  editFields(project, input, adding);
  if (adding) store.addProject(project);
  else store.updateProject(project);
  if (input.pinned === true && !project.pinned) store.pinProject(project.id);
  if (input.pinned === false && project.pinned) store.unpinProject(project.id);
  return summary(projectById(project.id));
}

function remove(input: Input) {
  fields(input, ['id', 'cascade']);
  const { id } = projectById(input.id);
  const store = useProjectStore();
  check(!('cascade' in input) || typeof input.cascade === 'boolean', 'cascade 必须是布尔值');
  const ids = [id, ...store.collectDescendantIds(id)];
  check(ids.length === 1 || input.cascade === true, '存在子项目，请确认后传入 cascade=true');
  requireIdle(ids);
  store.removeProject(id);
  return { removedIds: ids };
}

function groupSummary({ id, name }: ProjectGroup) { return { id, name }; }

function groups(input: Input) {
  const store = useProjectStore();
  const action = input.action;
  if (action === 'list') {
    fields(input, ['action']);
    return { groups: store.projectGroups.map(groupSummary) };
  }
  check(action === 'add' || action === 'rename' || action === 'remove', '不支持的分组操作');
  const id = action === 'add' ? undefined : text(input.id, 'id');
  if (id) check(store.projectGroups.some(g => g.id === id), '分组不存在');
  if (action === 'remove' && id) {
    fields(input, ['action', 'id']);
    store.removeProjectGroup(id);
    return { removedId: id };
  }
  fields(input, id ? ['action', 'name', 'id'] : ['action', 'name']);
  const name = text(input.name, 'name');
  check(!store.projectGroups.some(g => g.id !== id && g.name === name), '分组名称重复');
  if (id) store.updateProjectGroup(id, { name });
  else store.addProjectGroup({ name });
  return groupSummary(store.projectGroups.find(g => g.name === name)!);
}

function configureCommands(input: Input) {
  const p = projectById(input.id);
  const action = input.action;
  const keys = ['id', 'action'];
  if (action === 'list') {
    fields(input, keys);
    return commands(p);
  }
  const custom = p.customCommands ?? [];
  if (action === 'setQuick') {
    fields(input, [...keys, 'quickCommands']);
    check(Array.isArray(input.quickCommands), 'quickCommands 必须是数组');
    const quickCommands = input.quickCommands.map((item: unknown): ProjectQuickCommand => {
      fields(item, ['type', 'id']);
      check(item.type === 'script' || item.type === 'custom', '无效的命令类型');
      return { type: item.type, id: text(item.id, 'id') };
    });
    const resolved = resolveProjectQuickCommands({ ...p, quickCommands });
    check(resolved.length === quickCommands.length, '快捷命令缺失、重复或超出数量限制');
    p.quickCommands = resolved;
  } else if (action === 'add') {
    fields(input, [...keys, 'name', 'command']);
    const name = text(input.name, 'name');
    check(!custom.some(c => c.name === name), '命令名称重复');
    const command = text(input.command, 'command');
    const commandId = createProjectId();
    p.customCommands = [...custom, { id: commandId, name, command }];
    return { commandId, ...commands(p) };
  } else {
    check(action === 'update' || action === 'remove', '不支持的命令操作');
    const id = text(input.commandId, 'commandId');
    const existing = custom.find(c => c.id === id);
    check(existing && !existing.builtinId, '命令不存在或属于内置命令');
    requireCommandIdle(p.id, id);
    if (action === 'remove') {
      fields(input, [...keys, 'commandId']);
      p.customCommands = custom.filter(c => c.id !== id);
      if (p.quickCommands) p.quickCommands = resolveProjectQuickCommands(p);
    } else {
      fields(input, [...keys, 'commandId', 'name', 'command']);
      check('name' in input || 'command' in input, '请指定 name 或 command');
      const name = 'name' in input ? text(input.name, 'name') : existing.name;
      check(!custom.some(c => c.id !== id && c.name === name), '命令名称重复');
      const command = 'command' in input ? text(input.command, 'command') : existing.command;
      Object.assign(existing, { name, command });
    }
  }
  return commands(p);
}

const actions = {
  project_list: list,
  project_get: get,
  project_add: (input: Input) => saveProject(input, true),
  project_update: (input: Input) => saveProject(input, false),
  project_remove: remove,
  project_group: groups,
  project_command: configureCommands,
};

type Action = keyof typeof actions;

async function execute(name: Action, input: unknown) {
  check(getPersistenceState() === 'ready', '配置尚未就绪或处于只读保护，请检查项目管理器');
  object(input);
  const result = await actions[name](input);
  if (name !== 'project_list' && name !== 'project_get' && input.action !== 'list') {
    await flushPendingSave().catch(() => {
      throw new InputError('内存已更新但保存失败，请检查项目管理器并重试保存，勿重复添加');
    });
  }
  return result;
}

function failure(error: unknown) {
  return { ok: false, error: error instanceof InputError ? error.message : '操作失败，请检查项目管理器' };
}

async function batch(input: unknown) {
  fields(input, ['operations']);
  const items = input.operations;
  check(Array.isArray(items) && items.length > 0 && items.length <= 50, '每批需要 1 至 50 个操作');
  const results = [];
  for (const item of items) {
    try {
      fields(item, ['tool', 'arguments']);
      const tool = text(item.tool, 'tool');
      check(Object.prototype.hasOwnProperty.call(actions, tool) && tool !== 'project_get' && tool !== 'project_list', '批量操作不支持该工具');
      results.push(await execute(tool as Action, item.arguments));
    } catch (error) {
      return { ...failure(error), failedIndex: results.length, results };
    }
  }
  return { ok: true, results };
}

export function registerProjectTools(target: Window & { ztools?: Host; utools?: Host }, ready: Promise<void>) {
  const host = target.ztools ?? target.utools;
  if (!host?.registerTool) return;
  for (const [name, handler] of createProjectTools(ready)) host.registerTool(name, handler);
}

export function createProjectTools(ready: Promise<void>) {
  // 所有入口共用同一实例的串行队列，避免并发扫描同一目录后重复添加。
  const tools = new Map<string, Tool>();
  let tail = ready;
  for (const name of [...Object.keys(actions), 'project_batch']) {
    tools.set(name, input => {
      const task = tail.then(async () => name === 'project_batch'
        ? batch(input)
        : { ok: true, ...await execute(name as Action, input) }).catch(failure);
      tail = task.then(() => undefined);
      return task;
    });
  }
  return tools;
}
