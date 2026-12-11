'use strict';
/**
 * errors.js — 把底层库 / 系统抛出的英文错误翻译成中文，再交给界面显示。
 *
 * 插件自己的 throw 全部已经是中文（见 pipeline.js / service.js /
 * bmp-ico.js），漏网的是这里：Sharp / libvips 的 e.message 和 Node
 * fs 的 e.message / e.code 会原样冒到结果弹窗、toast 里（例如
 * "Input buffer contains unsupported image format"）。所有把错误交
 * 给用户看的出口（queue.js、service.js、input.js）都要先过
 * localizeError()，不要直接用 e.message。
 *
 * 规则：
 * - 已知的错误按特征翻译成一句中文，不带原文；
 * - 本来就是中文的原样返回；
 * - 认不出的英文不原样透传，改成一句通用中文提示（宁可少一点
 *   诊断信息，也不让界面出现英文）。
 */
const CODE_MESSAGES = {
  ENOENT: '文件不存在',
  EACCES: '没有权限访问该文件',
  EPERM: '没有权限访问该文件',
  EISDIR: '这是一个文件夹，不是图片文件',
  ENOTDIR: '路径不正确，其中包含非文件夹的部分',
  ENAMETOOLONG: '文件名过长',
  EFBIG: '文件过大',
  EMFILE: '同时打开的文件过多，请稍后重试',
  ENFILE: '同时打开的文件过多，请稍后重试',
};

// 按从具体到一般的顺序匹配；命中即返回，不再往下走。
const MESSAGE_RULES = [
  [/unsupported image format/i, '不支持的图片格式或文件已损坏'],
  [/input file is missing/i, '文件不存在'],
  [/no such file/i, '文件不存在'],
  [/unable to open/i, '文件不存在或无法打开'],
  [/premature end/i, '图片文件已损坏或不完整'],
  [/corrupt/i, '图片文件已损坏或不完整'],
  [/invalid image/i, '图片文件已损坏或不完整'],
  [/not a valid/i, '不是有效的图片文件'],
  [/bad image/i, '图片文件已损坏或不完整'],
  [/limitinputpixels|exceeds.*pixel|too many pixels|image.*too large/i, '图片尺寸过大，超出处理上限'],
  [/out of memory|cannot allocate/i, '内存不足，无法处理这张图片'],
  [/timed? ?out/i, '处理超时，请重试'],
  [/permission denied/i, '没有权限访问该文件'],
  [/is a directory/i, '这是一个文件夹，不是图片文件'],
  [/unsupported/i, '不支持的图片格式'],
  [/^vips/i, '图片文件已损坏或格式不受支持'],
];

function hasCjk(s) {
  return /[\u4e00-\u9fff]/.test(s);
}

/**
 * localizeError(err) -> string（中文）
 * err 可以是 Error、带 code 的系统错误对象，或纯字符串。
 */
function localizeError(err) {
  if (!err) return '处理失败，请重试';
  if (err && typeof err === 'object' && err.code && CODE_MESSAGES[err.code]) {
    return CODE_MESSAGES[err.code];
  }
  const msg = typeof err === 'string' ? err : (err.message || String(err));
  if (!msg || !msg.trim()) return '处理失败，请重试';
  if (hasCjk(msg)) return msg;
  for (const [re, text] of MESSAGE_RULES) {
    if (re.test(msg)) return text;
  }
  return '处理失败，请检查文件是否损坏或格式是否受支持';
}

module.exports = { localizeError };
