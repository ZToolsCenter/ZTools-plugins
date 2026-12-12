const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const manifest = require('../plugin.json');
const dest = path.join(root, 'dist');
if (manifest.version !== require('../package.json').version) throw Error('版本号不一致');
fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest);
for (const item of ['plugin.json', 'index.html', 'logo.svg', 'preload', 'ui']) {
  fs.cpSync(path.join(root, item), path.join(dest, item), { recursive: true });
}
for (const file of [manifest.main, manifest.logo, manifest.preload]) fs.accessSync(path.join(dest, file));
console.log('视频批量处理 ' + manifest.version + ' 构建完成');
