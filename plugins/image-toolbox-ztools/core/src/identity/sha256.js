/**
 * sha256.js — 纯 JS SHA-256（无环境依赖）
 *
 * 为什么不用 crypto.subtle
 * ----------------------
 * 协议文本的哈希要在**任何**宿主里都能现算：浏览器（Web）、Electron
 * （uTools/ZTools 的 file:// 页面）、Node 门禁脚本。`crypto.subtle.digest`
 * 只在**安全上下文**里可用，且是异步 API；一旦宿主落在非安全上下文
 * （部分 Electron 配置、某些内嵌 WebView），协议校验就会静默失去依据。
 *
 * 这里用一份自带的纯 JS 实现（约 100 行）换来「到处都能算、同步返回、
 * 结果与 node:crypto 一致」的确定性。门禁脚本 scripts/verify-agreement-gate.mjs
 * 会拿 node:crypto 做交叉比对，防止本实现与标准实现漂移。
 *
 * 用法：
 *   import { sha256Hex } from '../identity/sha256.js';
 *   sha256Hex('协议全文');   // → 64 位小写 hex
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

const HEX = '0123456789abcdef';

/** 32 位右循环。 */
function rotr(x, n) {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

/**
 * 把字符串编码成 UTF-8 字节。
 *
 * 优先用 TextEncoder（浏览器与 Node 都有）；宿主缺失时退回手写编码，
 * 保证「任何地方都能算同一个哈希」。
 *
 * @param {string} text
 * @returns {Uint8Array}
 */
export function utf8Bytes(text) {
  const str = String(text ?? '');
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }

  const out = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.codePointAt(i);
    if (code > 0xffff) {
      // 代理对：codePointAt 已经合并成码点，跳过低位代理
      i++;
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return Uint8Array.from(out);
}

/**
 * 计算字节序列的 SHA-256。
 * @param {Uint8Array|number[]} bytes
 * @returns {string} 64 位小写 hex
 */
export function sha256HexBytes(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  const len = input.length;

  // 填充：0x80 + 若干 0x00 + 8 字节长度，整体补齐到 64 字节的倍数
  const total = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(total);
  buf.set(input);
  buf[len] = 0x80;

  const view = new DataView(buf.buffer);
  // 长度按比特记（64 位大端）；协议文本远小于 512MB，高 32 位恒为 0
  view.setUint32(total - 8, Math.floor(len / 536870912) >>> 0);
  view.setUint32(total - 4, (len << 3) >>> 0);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < total; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4);
    }
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) >>> 0;
      const s1 = (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h[0];
    let b = h[1];
    let c = h[2];
    let d = h[3];
    let e = h[4];
    let f = h[5];
    let g = h[6];
    let hh = h[7];

    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;

      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  let hex = '';
  for (let i = 0; i < 8; i++) {
    const value = h[i];
    for (let shift = 28; shift >= 0; shift -= 4) {
      hex += HEX[(value >>> shift) & 0xf];
    }
  }
  return hex;
}

/**
 * 计算字符串的 SHA-256（按 UTF-8 编码）。
 * @param {string} text
 * @returns {string} 64 位小写 hex
 */
export function sha256Hex(text) {
  return sha256HexBytes(utf8Bytes(text));
}

export default { sha256Hex, sha256HexBytes, utf8Bytes };
