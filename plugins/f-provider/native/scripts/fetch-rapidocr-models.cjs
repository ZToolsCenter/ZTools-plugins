'use strict';
// 构建 RapidOCR 引擎模型：从 ModelScope RapidAI/RapidOCR v3.10.0 拉取
// PP-OCRv6 small 检测/识别模型、PP-OCRv4 mobile 方向分类模型与字典，
// 统一重命名落到 dist/rapidocr/models/：
//   det.onnx   ← onnx/PP-OCRv6/det/PP-OCRv6_det_small.onnx
//   rec.onnx   ← onnx/PP-OCRv6/rec/PP-OCRv6_rec_small.onnx
//   cls.onnx   ← onnx/PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx
//   dict.txt   ← paddle/PP-OCRv6/rec/PP-OCRv6_rec_small/ppocrv6_dict.txt
//
// 模型来源：RapidAI/RapidOCR（Apache-2.0），上游权重来自 PaddleOCR（Apache-2.0）。
// 每个文件下载后校验 SHA256，与 RapidOCR default_models.yaml 记录一致。
//
// 行为：
//   * 幂等：四个文件齐全且校验通过则跳过（除非 --force）。
//   * 走 ModelScope 直连（国内可访问，无需 GH 代理）。
//   * 容错：网络失败时打印清晰告警并退出码 0，不阻断构建；模型缺失时
//     copy-rapidocr.mjs 会硬失败，避免 Release 资产不全。
//
// 用法：node native/scripts/fetch-rapidocr-models.cjs [--force]
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const BASE = 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0';
const FILES = [
  {
    name: 'det.onnx',
    url: `${BASE}/onnx/PP-OCRv6/det/PP-OCRv6_det_small.onnx`,
    sha256: '090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f',
    size: 9.9
  },
  {
    name: 'rec.onnx',
    url: `${BASE}/onnx/PP-OCRv6/rec/PP-OCRv6_rec_small.onnx`,
    sha256: '6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884',
    size: 21.2
  },
  {
    name: 'cls.onnx',
    url: `${BASE}/onnx/PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx`,
    sha256: 'e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c',
    size: 0.6
  },
  {
    name: 'dict.txt',
    url: `${BASE}/paddle/PP-OCRv6/rec/PP-OCRv6_rec_small/ppocrv6_dict.txt`,
    sha256: 'b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d',
    size: 0.1
  }
];

function log(...a) { console.log('[fetch-rapidocr-models]', ...a); }
function warn(...a) { console.warn('[fetch-rapidocr-models] WARNING:', ...a); }

function parseArgs(argv) {
  const out = { force: false };
  for (const a of argv) if (a === '--force') out.force = true;
  return out;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function isValid(file, expected) {
  if (!fs.existsSync(file)) return false;
  try {
    return sha256File(file).toLowerCase() === expected.toLowerCase();
  } catch (_) {
    return false;
  }
}

// 下载文件，支持 3xx 跟随 + 进度日志。
function downloadFile(url, dest, label) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(url) } catch (e) { reject(e); return }
    const client = parsed.protocol === 'https:' ? https : require('node:http');
    const req = client.get(parsed, { headers: { 'User-Agent': 'f-provider-build/1.4.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, parsed).toString();
        downloadFile(next, dest, label).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode));
        return;
      }
      const total = Number(res.headers['content-length']) || 0;
      let loaded = 0, lastLog = 0;
      const file = fs.createWriteStream(dest);
      res.on('data', (chunk) => {
        loaded += chunk.length;
        const now = Date.now();
        if (now - lastLog > 1500) {
          lastLog = now;
          const pct = total > 0 ? Math.round((loaded / total) * 100) : '?';
          const mb = (loaded / 1048576).toFixed(1);
          log(`${label}: ${mb} MB (${pct}%)`);
        }
      });
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve()));
      file.on('error', (err) => {
        try { fs.unlinkSync(dest) } catch (_) {}
        reject(err);
      });
    });
    req.on('error', reject);
  });
}

async function fetchOne(file, modelsDir, force) {
  const dest = path.join(modelsDir, file.name);
  if (!force && isValid(dest, file.sha256)) {
    log(`${file.name} 已存在且校验通过，跳过。`);
    return;
  }
  log(`下载 ${file.name}（约 ${file.size}MB）...`);
  const tmp = dest + '.download';
  try {
    await downloadFile(file.url, tmp, file.name);
    const sum = sha256File(tmp).toLowerCase();
    if (sum !== file.sha256.toLowerCase()) {
      throw new Error(`SHA256 不匹配（期望 ${file.sha256}，实际 ${sum}）`);
    }
    fs.renameSync(tmp, dest);
    const stat = fs.statSync(dest);
    log(`${file.name} 完成：${(stat.size / 1048576).toFixed(1)} MB，校验通过`);
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch (_) {}
    throw e;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const repoRoot = path.resolve(__dirname, '..', '..');
  const modelsDir = path.join(repoRoot, 'dist', 'rapidocr', 'models');
  fs.mkdirSync(modelsDir, { recursive: true });

  const allValid = FILES.every((f) => isValid(path.join(modelsDir, f.name), f.sha256));
  if (!opts.force && allValid) {
    log('RapidOCR 模型已齐全且校验通过，跳过下载。');
    return;
  }

  try {
    for (const f of FILES) {
      await fetchOne(f, modelsDir, opts.force);
    }
    const missing = FILES.filter((f) => !isValid(path.join(modelsDir, f.name), f.sha256));
    if (missing.length) {
      warn('缺少或校验失败:', missing.map((m) => m.name).join(', '));
    } else {
      log('RapidOCR 模型就绪。');
    }
  } catch (e) {
    warn('获取 RapidOCR 模型失败:', e && e.message ? e.message : String(e));
    warn('联网后可重新运行 `npm run fetch:rapidocr` 自动获取，或在插件内点击「下载」。');
  }
}

main();
