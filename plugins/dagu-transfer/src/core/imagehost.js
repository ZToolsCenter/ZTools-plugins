// 图床上传的纯函数：请求怎么发（地址、头、参数名）、响应里怎么找图片地址、失败怎么翻译。
// Token 出现在请求头里，由 Node 侧执行；这里构造的任何「给人看」的文案都不含 Token。

import { CONTROL_CHARS } from './scp-args.js';

export const DEFAULT_FILE_FIELD = 'file';

// 响应里依次尝试的地址路径。这些是常见图床返回结构的共识：PicGo/ShareX/uPic 的通用配置与此一致。
const RESPONSE_PATHS = Object.freeze([
  'data.url',
  'data.links.url',
  'data.link',
  'data.data.url',
  'url',
  'src',
  'image.url',
  'data.image.url',
  'images.0.url',
  'data.images.0.url'
]);

// 解析高级选项里的自定义请求头 JSON。返回 { headers } 或 { problem }。
export function parseCustomHeaders(json) {
  const value = String(json ?? '').trim();
  if (!value) return { headers: {} };
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    return { problem: '必须是 JSON 对象，键和值都是字符串' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { problem: '必须是 JSON 对象，键和值都是字符串' };
  }
  const headers = {};
  for (const [name, headerValue] of Object.entries(parsed)) {
    if (typeof headerValue !== 'string') return { problem: '必须是 JSON 对象，键和值都是字符串' };
    headers[name] = headerValue;
  }
  return { headers };
}

// 校验用的同一套判断：合法返回空串，不合法返回原因。
export function parseHeadersProblem(json) {
  const { problem } = parseCustomHeaders(json);
  return problem || '';
}

// 按点分路径（含数字下标）从对象里取值；任何一步不是对象或数组就返回 undefined。
// 数组下标两种写法都认：data.images.0.url 与 data.images[0].url（后者是图床文档里常见的写法）。
export function valueAtPath(data, path) {
  const keys = String(path ?? '')
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  let current = data;
  for (const key of keys) {
    if (current == null || typeof current !== 'object') return undefined;
    current = current[key];
  }
  return typeof current === 'string' ? current : undefined;
}

// 图片地址应是可访问的 URL；返回去掉首尾空白的地址，其余一律不算。
const asUrl = (value) => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed ? trimmed : '';
};

// 从响应文本里找图片地址。响应是「一行以 http(s):// 开头的纯文本」时直接取它（catbox 等图床
// 的响应不是 JSON，就是一行地址）。自定义路径优先（填了就以它为准，找不到也不再尝试其它路径），
// 否则按常见结构逐个尝试。找到相对地址时拼前缀：用户填的地址前缀，或者 API 地址自己的域名。
export function extractImageUrl(bodyText, { responsePath = '', urlPrefix = '', api = '' } = {}) {
  const raw = String(bodyText ?? '');
  // 纯文本形态：第一行以 http(s):// 开头就当地址（catbox 等站点的响应）。
  const firstLine = raw.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
  if (/^https?:\/\//i.test(firstLine)) return { url: firstLine };

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { url: '' };
  }
  const prefix = (value) => {
    const found = asUrl(value);
    if (!found || /^https?:\/\//i.test(found)) return found;
    const base = String(urlPrefix || '').trim() || originOf(api);
    return base ? `${base.replace(/\/+$/, '')}/${found.replace(/^\/+/, '')}` : found;
  };
  if (String(responsePath ?? '').trim()) {
    return { url: prefix(valueAtPath(data, responsePath)) || '' };
  }
  for (const path of RESPONSE_PATHS) {
    const found = prefix(valueAtPath(data, path));
    if (found) return { url: found };
  }
  return { url: '' };
}

function originOf(api) {
  try {
    return new URL(api).origin;
  } catch {
    return '';
  }
}

// 构造交给 Node 侧执行的请求描述。headers 里带着 Token（Authorization 或用户自定义头），
// 它只进入这一个字段，随请求发送；错误与日志都不回显它。
export function buildImageHostRequest({ target, source, timeoutMs }) {
  const custom = parseCustomHeaders(target.customHeaders);
  const headers = { ...custom.headers };
  // Token 填了就发 Authorization: Bearer；用户在自定义头里写了 Authorization 则以用户的为准。
  if (target.token && !Object.keys(headers).some((name) => name.toLowerCase() === 'authorization')) {
    headers.Authorization = `Bearer ${target.token}`;
  }
  return {
    url: target.api,
    headers,
    fileField: String(target.fileNameField || '').trim() || DEFAULT_FILE_FIELD,
    filePath: source.path,
    fileName: source.name,
    ...(timeoutMs ? { timeoutMs } : {})
  };
}

// 请求没到 2xx 时的失败翻译。文案不回显响应原文里的头，只摘取响应正文里像原因的片段。
export function describeImageHostFailure({ status = null, body = '', reason = '', message = '' } = {}) {
  if (reason === 'timeout') return '上传超时：网络不可达或图床响应过慢，请检查网络后重试';
  if (reason === 'network') {
    const text = String(message || '');
    if (/ENOTFOUND|EAI_AGAIN/.test(text)) return '无法解析图床域名，请检查 API 地址或网络';
    if (/ECONNREFUSED/.test(text)) return '连接被拒绝，请检查 API 地址和端口';
    if (/ETIMEDOUT|ECONNRESET|EPIPE|socket hang up/i.test(text)) return '连接中断，请检查网络后重试';
    if (/CERT|SSL|TLS/i.test(text)) return '证书校验失败，请检查图床的 HTTPS 配置';
    return `网络失败：${text}`;
  }
  if (reason === 'read-file') return '待分享的文件已不可用，请重新分享';
  if (reason === 'bad-url') return 'API 地址不合法，必须以 http:// 或 https:// 开头';
  if (status === 401 || status === 403) return '图床认证失败：请检查 Token';
  if (status === 404) return '接口地址不存在，请检查 API 地址';
  // 网关对 POST 返回 405 通常是地址路径不对（接口存在但不接受上传）；错误页的标题只是重复状态码，不带。
  if (status === 405) {
    return '这个接口不接受上传请求（HTTP 405），请核对图床的 API 地址';
  }
  if (status != null) {
    const detail = reasonSnippet(body);
    const base = detail ? `图床拒绝上传（HTTP ${status}）：${detail}` : `图床拒绝上传（HTTP ${status}）`;
    // 其余 4xx（图床明确拒绝了这次请求）：补一句通用提示，最常见的踩坑是文件参数名没按图床要求设置。
    if (status >= 400 && status < 500) {
      return `${base}。常见原因：文件参数名与图床要求不符，可在高级选项里设置`;
    }
    return base;
  }
  return '上传失败';
}

// 响应正文里的简短原因：优先 message/error 字段；HTML 响应提取标题（网关错误页是 HTML），
// 其余截取开头一小段；不包含任何请求头。
function reasonSnippet(body) {
  const raw = String(body ?? '');
  try {
    const data = JSON.parse(raw);
    // error 是字符串（裸错误文本）或对象（ImgBB 式 error.message）都认。
    for (const path of ['message', 'error', 'error.message', 'data.message', 'msg']) {
      const value = valueAtPath(data, path);
      if (typeof value === 'string' && value.trim()) return oneLine(value).slice(0, 120);
    }
  } catch {
    // 不是 JSON 就按文本处理
  }
  const title = /<title>([\s\S]*?)<\/title>/i.exec(raw)?.[1];
  if (title && title.trim()) return oneLine(title).slice(0, 120);
  return oneLine(raw).slice(0, 120);
}

const oneLine = (text) => text.replace(/\s+/g, ' ').trim();

// 图床上传超时：45 秒。图片上传通常几秒内完成，45 秒已覆盖大图与慢网；
// 网络不可达时 120 秒的全量等待是纯白等（SSH 文件传输保持自己的 120 秒，互不相干）。
export const UPLOAD_TIMEOUT_MS = 45 * 1000;

// 响应正文交给页面侧解析时的上限；图床的正常响应远小于这个值。
export const MAX_RESPONSE_BODY_BYTES = 2 * 1024 * 1024;

// multipart 的文件名与参数名都由页面侧决定；这里只检查不会把请求写坏的字符。
export function fileNameFieldProblem(value) {
  if (/\s/.test(value) || CONTROL_CHARS.test(value)) return '文件参数名不能包含空格或控制字符';
  return '';
}
