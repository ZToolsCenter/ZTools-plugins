/**
 * 构建后处理脚本
 * 将 plugin.json、preload.js、logo.png 复制到 dist/ 目录
 * 确保 ZTools 能正确加载插件
 */
const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

const filesToCopy = [
  { src: 'plugin.json', dest: 'plugin.json' },
  { src: 'preload.js', dest: 'preload.js' },
  { src: 'logo.png', dest: 'logo-v2.png' },
];

// 确保 dist 目录存在
if (!fs.existsSync(distDir)) {
  fs.mkdirSync(distDir, { recursive: true });
}

console.log('\n📦 Preparing ZTools plugin...\n');

for (const file of filesToCopy) {
  const srcPath = path.join(rootDir, file.src);
  const destPath = path.join(distDir, file.dest);
  
  if (fs.existsSync(srcPath)) {
    fs.copyFileSync(srcPath, destPath);
    console.log(`  ✅ ${file.src} -> dist/${file.dest}`);
  } else {
    console.log(`  ⚠️  ${file.src} not found, skipping`);
  }
}

// 验证目录结构
console.log('\n📁 dist/ contents:');
const distFiles = fs.readdirSync(distDir);
distFiles.forEach(f => {
  const stat = fs.statSync(path.join(distDir, f));
  const size = stat.isDirectory() ? '(dir)' : `${(stat.size / 1024).toFixed(1)} KB`;
  console.log(`    ${f} ${size}`);
});

console.log('\n✨ Plugin dist is ready for local install!\n');
