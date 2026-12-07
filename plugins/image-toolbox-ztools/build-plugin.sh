#!/usr/bin/env bash
# ZTools 商店 CI 构建入口：从完整源码构建图片工具箱 ZTools 端插件。
# 产物放到 dist/ 供官方 build-plugins.js 打包上架。
set -euo pipefail
cd "$(dirname "$0")"

# 项目是 pnpm workspace；公共源上的 @moruteaven/identity-sdk@0.7.0-dev.0
# 与私有源 integrity 完全一致，无需私有凭证。
corepack enable
corepack prepare pnpm@11.7.0 --activate
pnpm install --frozen-lockfile

# 完整构建（含所有质量门禁），产出 dist/zTools/
node scripts/build.mjs

# 官方 getPackageDir 以 dist/ 为打包源：把 zTools 产物提升为 dist/
rm -rf dist-new
mkdir -p dist-new
cp -r dist/zTools/. dist-new/
rm -rf dist
mv dist-new dist