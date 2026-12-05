// 上传/下载目标（本地目录、SSH 服务器或图床）的归一化、校验与展示文案。

import { CONTROL_CHARS, remotePathProblem } from './scp-args.js';
import { parseHeadersProblem } from './imagehost.js';

export const TARGET_TYPES = Object.freeze(['local', 'ssh', 'imagehost']);

// user@host，或 ~/.ssh/config 里的别名（不含 @）。
const SSH_TARGET = /^[A-Za-z0-9][A-Za-z0-9._-]*(@[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
const ABSOLUTE_LOCAL_PATH = /^([A-Za-z]:[\\/]|\\\\|\/(?!\/))/;
const HTTP_URL = /^https?:\/\//;
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

const text = (value) => String(value ?? '').trim();

export function createTargetId(random = Math.random) {
  return `t-${Array.from({ length: 10 }, () => ID_ALPHABET[Math.floor(random() * 36)]).join('')}`;
}

export function normalizeTarget(raw = {}) {
  const type = TARGET_TYPES.includes(raw.type) ? raw.type : 'local';
  return {
    id: text(raw.id) || createTargetId(),
    name: text(raw.name),
    type,
    dir: type === 'local' ? text(raw.dir) : '',
    target: type === 'ssh' ? text(raw.target) : '',
    port: type === 'ssh' ? text(raw.port) : '',
    remoteDir: type === 'ssh' ? text(raw.remoteDir) : '',
    // 图床：API 地址与高级选项。Token 是密钥，像 SSH 密码一样不在这里（不进偏好文档），
    // 由 pickPasswords / withPasswords 单独搬运，见下方。
    ...(type === 'imagehost' ? {
      api: text(raw.api),
      fileNameField: text(raw.fileNameField),
      customHeaders: text(raw.customHeaders),
      responsePath: text(raw.responsePath),
      urlPrefix: text(raw.urlPrefix)
    } : {})
  };
}

// 返回「字段名 → 错误文案」，为空对象表示合法。others 用来检查名称是否与其它目标重复。
export function validateTarget(target, others = []) {
  const errors = {};
  if (!target.name) {
    errors.name = '请填写名称';
  } else if (others.some((other) => other.id !== target.id && other.name.toLowerCase() === target.name.toLowerCase())) {
    errors.name = '名称已被其它目标使用';
  }
  if (target.type === 'local') {
    if (!target.dir) errors.dir = '请选择本地目录';
    else if (!ABSOLUTE_LOCAL_PATH.test(target.dir)) errors.dir = '必须是绝对路径';
    return errors;
  }
  if (target.type === 'imagehost') {
    if (!target.api) errors.api = '请填写 API 地址';
    else if (!HTTP_URL.test(target.api)) errors.api = '必须以 http:// 或 https:// 开头';
    // Token 与密码同一规则：askpass 与请求头都按整段文本使用，不能有换行或控制字符。
    if (target.token && CONTROL_CHARS.test(target.token)) errors.token = 'Token 不能包含换行或控制字符';
    if (target.fileNameField && (/\s/.test(target.fileNameField) || CONTROL_CHARS.test(target.fileNameField))) {
      errors.fileNameField = '文件参数名不能包含空格或控制字符';
    }
    if (target.customHeaders && parseHeadersProblem(target.customHeaders)) {
      errors.customHeaders = '必须是 JSON 对象，键和值都是字符串';
    }
    if (target.responsePath && CONTROL_CHARS.test(target.responsePath)) {
      errors.responsePath = '地址路径不能包含换行或控制字符';
    }
    if (target.urlPrefix && !HTTP_URL.test(target.urlPrefix)) {
      errors.urlPrefix = '必须以 http:// 或 https:// 开头';
    }
    return errors;
  }
  if (!target.target) errors.target = '请填写 user@host 或 ~/.ssh/config 里的别名';
  else if (!SSH_TARGET.test(target.target)) errors.target = '只能填 user@host 或 ~/.ssh/config 中的别名';
  if (target.port && !(/^\d{1,5}$/.test(target.port) && Number(target.port) >= 1 && Number(target.port) <= 65535)) {
    errors.port = '端口须是 1 到 65535 的整数';
  }
  const problem = remotePathProblem(target.remoteDir);
  if (problem) errors.remoteDir = problem;
  return errors;
}

// 读出来的配置只保留合法目标，避免一条坏数据让整个列表不可用。密码与 Token 不在这里：它们单独存放，见 pickPasswords。
export function normalizeConfig(raw = {}) {
  const targets = [];
  for (const item of Array.isArray(raw?.targets) ? raw.targets : []) {
    const target = normalizeTarget(item);
    if (!Object.keys(validateTarget(target, targets)).length) targets.push(target);
  }
  const lastUsedId = text(raw?.lastUsedId);
  return {
    targets,
    downloadDir: text(raw?.downloadDir),
    lastUsedId: targets.some((target) => target.id === lastUsedId) ? lastUsedId : '',
    syncSecrets: raw?.syncSecrets === true
  };
}

// 把各个目标上保存的「密钥」（SSH 密码、图床 Token）拆成「目标 id → 密钥」的表；
// 密钥不进偏好文档。SSH 与图床共用一张表，各自的字段名见 secretField。
export function pickPasswords(config) {
  const passwords = {};
  for (const target of Array.isArray(config?.targets) ? config.targets : []) {
    const field = secretField(target?.type);
    if (!field) continue;
    const password = text(target[field]);
    if (password) passwords[target.id] = password;
  }
  return passwords;
}

// 把密钥表并回各个目标；表里没有的目标不带相应字段。
export function withPasswords(config, passwords = {}) {
  return {
    ...config,
    targets: config.targets.map((target) => {
      const field = secretField(target.type);
      const password = field ? text(passwords?.[target.id]) : '';
      return password ? { ...target, [field]: password } : target;
    })
  };
}

// 各类型目标存放密钥的字段名；不需要密钥的目标类型返回空。
function secretField(type) {
  if (type === 'ssh') return 'password';
  if (type === 'imagehost') return 'token';
  return '';
}

// 列表里展示的目标位置；图床显示 API 域名。
export function targetDestination(target) {
  if (target.type === 'local') return target.dir;
  if (target.type === 'imagehost') return apiHost(target.api) || target.api;
  const port = target.port ? `（端口 ${target.port}）` : '';
  return `${target.target}:${target.remoteDir}${port}`;
}

// 从 API 地址里取出域名（含端口）；地址不合法时返回空串。
export function apiHost(api) {
  try {
    return new URL(api).host;
  } catch {
    return '';
  }
}

// SSH 目标标出登录方式，图床目标标出类型；本地目录没有标记。
export function targetAuthLabel(target) {
  if (target.type === 'imagehost') return '图床';
  if (target.type !== 'ssh') return '';
  return target.password ? '密码登录' : '免密登录';
}
