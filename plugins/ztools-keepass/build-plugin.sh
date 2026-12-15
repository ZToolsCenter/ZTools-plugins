#!/usr/bin/env bash
# build-plugin.sh — 插件构建入口（ZTools 中心仓库 CI 调用）
# 流程：下载 KeeWeb 官方单文件发行版（pinned v1.18.7）→ 解压 → 提取 bundle/CSS
#       并应用 WebDAV 兼容补丁 → 组装 dist/。仓库内不保存任何编译产物。
set -euo pipefail
cd "$(dirname "$0")"

KEEWEB_VERSION=1.18.7
ASSET_URL="https://github.com/keeweb/keeweb/releases/download/v${KEEWEB_VERSION}/KeeWeb-${KEEWEB_VERSION}.html.zip"

echo "[build] downloading KeeWeb ${KEEWEB_VERSION} single-file dist..."
curl -fsSL --retry 3 -o .keeweb-dist.zip "$ASSET_URL"

echo "[build] extracting zip..."
rm -rf .keeweb-dist
if command -v unzip >/dev/null 2>&1; then
  unzip -q -o .keeweb-dist.zip -d .keeweb-dist
else
  python3 -m zipfile -e .keeweb-dist.zip .keeweb-dist
fi

HTML="$(find .keeweb-dist -name 'index.html' -type f | head -n 1)"
if [ -z "$HTML" ]; then
  echo "[build] ERROR: index.html not found inside release zip" >&2
  exit 1
fi

echo "[build] extracting bundle & css, applying webdav patch..."
rm -rf dist
node scripts/extract-keeweb.cjs "$HTML" dist

rm -rf .keeweb-dist .keeweb-dist.zip
echo "[build] done. dist/ is the packaging source."
