import { pinyin } from 'pinyin-pro';
import type { BuiltinCommandId, CustomCommand, Project, ProjectGroup } from '../types';
import {
  getCustomCommandDisplayNameByLocale,
  getProjectCommandKey,
  getRunnableProjectScripts,
} from './projectCommands';

interface Spelling {
  full: string;
  initials: string;
  boundaries: Set<number>;
}

interface Field {
  value: string;
  spelling?: Spelling;
}

export interface ProjectSearchEntry {
  name: Field;
  path: Field;
  labels: Field[];
  description: Field;
  commands: Map<string, Field[]>;
}

const COMMON_SEPARATOR_RE = /[\s._\-/:\\·—–：；／－、，,;()（）[\]【】]+/g;

const EXTRA_BUILTIN_ALIASES: Partial<Record<BuiltinCommandId, readonly string[]>> = {
  install_dependencies: ['Install Deps'],
};

export function compactSearchText(text: string): string {
  return text.toLowerCase().replace(/ü/g, 'v').replace(COMMON_SEPARATOR_RE, '');
}

export function projectSearchTerms(query: string): string[] {
  const rawWords = query.trim().split(/\s+/).filter(Boolean);
  if (!rawWords.length) return [];
  const compactWords = rawWords.map(compactSearchText).filter(Boolean);
  // 存在有效关键词时忽略空格间夹杂的纯分隔符（如「山洪 - 柞水」）；
  // 整个查询全由分隔符组成时保留原文，避免退化为空查询误匹配全部项目。
  return compactWords.length ? compactWords : rawWords.map(word => word.toLowerCase());
}

const pinyinCache = new Map<string, Spelling>();

function field(text: string): Field {
  const value = compactSearchText(text);
  if (!/\p{Script=Han}/u.test(text)) return { value };
  let spelling = pinyinCache.get(text);
  if (!spelling) {
    const syllables = pinyin(text, { toneType: 'none', type: 'array', v: true });
    spelling = { full: '', initials: '', boundaries: new Set([0]) };
    for (const syllable of syllables) {
      const part = compactSearchText(syllable);
      if (!part) continue;
      spelling.full += part;
      spelling.initials += part[0];
      spelling.boundaries.add(spelling.full.length);
    }
    if (pinyinCache.size >= 4096) pinyinCache.clear();
    pinyinCache.set(text, spelling);
  }
  return { value, spelling };
}

// sh 是“沙盒”的首字母，不能因“山洞”的全拼以 sh 开头就命中。
function matchesPinyin({ spelling }: Field, term: string): boolean {
  if (!spelling) return false;
  const { initials, full, boundaries } = spelling;
  if (initials.includes(term)) return true;
  for (let i = full.indexOf(term); i >= 0; i = full.indexOf(term, i + 1)) {
    if (boundaries.has(i) && boundaries.has(i + term.length)) return true;
  }
  return false;
}

function includes(field: Field, term: string): boolean {
  return field.value.includes(term) || matchesPinyin(field, term);
}

export function collectCustomCommandSearchNames(
  command: Pick<CustomCommand, 'name' | 'builtinId'>,
): string[] {
  const names = new Set<string>();
  if (command.builtinId) {
    const zh = getCustomCommandDisplayNameByLocale(command, 'zh');
    const en = getCustomCommandDisplayNameByLocale(command, 'en');
    if (zh) names.add(zh);
    if (en) names.add(en);
    for (const alias of EXTRA_BUILTIN_ALIASES[command.builtinId] ?? []) {
      names.add(alias);
    }
  }
  // 内置命令（如 Java 预设）持久化时可能将内部 key（java_run 等）作为兜底 name；
  // 已有本地化显示名时不再收录该内部 key，避免搜「java」误命中与刷屏。
  if (names.size === 0 && command.name?.trim()) {
    names.add(command.name.trim());
  }
  return [...names];
}

// 共享索引只保存可搜索的字段，命令正文仅由快速搜索单独读取。
export function buildProjectSearchEntry(project: Project, groupName = ''): ProjectSearchEntry {
  const commands = new Map<string, Field[]>();
  for (const script of getRunnableProjectScripts(project)) {
    commands.set(getProjectCommandKey('script', script), [field(script)]);
  }
  for (const command of project.customCommands ?? []) {
    const names = collectCustomCommandSearchNames(command);
    if (names.length) {
      commands.set(getProjectCommandKey('custom', command.id), names.map(field));
    }
  }
  return {
    name: field(project.name),
    path: field(project.path),
    labels: [groupName, ...(project.tags ?? [])].filter(Boolean).map(field),
    description: field(project.description ?? ''),
    commands,
  };
}

export function buildProjectSearchIndex(projects: readonly Project[], groups: readonly ProjectGroup[]) {
  const names = new Map(groups.map(group => [group.id, group.name]));
  const index = new Map<string, ProjectSearchEntry>();
  for (const project of projects) {
    index.set(project.id, buildProjectSearchEntry(project, project.groupId ? names.get(project.groupId) : undefined));
  }
  return index;
}

function nameScore(name: string, term: string): number {
  if (name === term) return 0;
  if (name.startsWith(term)) return 1;
  return name.includes(term) ? 2 : Infinity;
}

function metadataScore(entry: ProjectSearchEntry, term: string): number {
  const score = nameScore(entry.name.value, term);
  if (score !== Infinity) return score;
  if (entry.labels.some(label => label.value.includes(term))) return 3;
  if (entry.path.value.includes(term)) return 4;
  if (matchesPinyin(entry.name, term) || matchesPinyin(entry.path, term)
    || entry.labels.some(label => matchesPinyin(label, term))) return 5;
  if (includes(entry.description, term)) return 6;
  return Infinity;
}

// 每个词都必须命中，允许分属不同字段。同分时保留项目原顺序。
function projectScore(entry: ProjectSearchEntry, terms: readonly string[]): number {
  let score = 0;
  for (const term of terms) {
    let best = metadataScore(entry, term);
    if (best === Infinity) {
      for (const commandFields of entry.commands.values()) {
        if (commandFields.some(command => includes(command, term))) {
          best = 7;
          break;
        }
      }
      if (best === Infinity) return Infinity;
    }
    score += best;
  }
  return score;
}

export function projectSearchEntryMatches(entry: ProjectSearchEntry, terms: readonly string[]): boolean {
  return projectScore(entry, terms) !== Infinity;
}

export function rankProjects(projects: readonly Project[], index: ReadonlyMap<string, ProjectSearchEntry>, terms: readonly string[]) {
  const matches: { project: Project; score: number }[] = [];
  const fullName = terms.join('');
  for (const project of projects) {
    const entry = index.get(project.id);
    if (!entry) continue;
    const score = entry.name.value === fullName ? 0 : projectScore(entry, terms);
    if (score !== Infinity) matches.push({ project, score });
  }
  return matches.sort((a, b) => a.score - b.score).map(match => match.project);
}

// 至少一个词要命中当前命令，其他词可由所属项目补齐，不能从另一条命令借词。
export function quickCommandScore(
  entry: ProjectSearchEntry,
  terms: readonly string[],
  commandKey: string,
  body: string,
): number {
  const commandFields = entry.commands.get(commandKey);
  if (!commandFields?.length) return Infinity;
  let matched = false;
  let score = 0;
  for (const term of terms) {
    let nameBest = Infinity;
    let pinyinMatched = false;
    for (const command of commandFields) {
      const m = nameScore(command.value, term);
      if (m < nameBest) nameBest = m;
      if (nameBest === 0) break;
      if (!pinyinMatched && matchesPinyin(command, term)) pinyinMatched = true;
    }
    if (nameBest !== Infinity) score += nameBest;
    else if (pinyinMatched) score += 3;
    else if (body.includes(term)) score += 4;
    else {
      const context = metadataScore(entry, term);
      if (context === Infinity) return Infinity;
      score += context;
      continue;
    }
    matched = true;
  }
  return matched ? score : Infinity;
}
