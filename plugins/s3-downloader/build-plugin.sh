#!/usr/bin/env bash
set -euo pipefail

npm ci --omit=dev --no-audit --no-fund

node - <<'NODE'
const fs = require('node:fs')
const path = require('node:path')

const packageDir = path.dirname(require.resolve('@fagao-ai/opendal-s3/package.json'))
const requiredBinaries = [
  'opendal_s3.darwin-arm64.node',
  'opendal_s3.darwin-x64.node',
  'opendal_s3.win32-x64-msvc.node',
  'opendal_s3.linux-x64-gnu.node'
]

for (const file of requiredBinaries) {
  if (!fs.existsSync(path.join(packageDir, file))) {
    throw new Error(`Missing native binding: ${file}`)
  }
}

const { Operator } = require('@fagao-ai/opendal-s3')
if (typeof Operator !== 'function') {
  throw new Error('Native download binding is unavailable')
}

console.log('Native download binding OK:', process.platform, process.arch)
NODE
