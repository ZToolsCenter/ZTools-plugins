#!/usr/bin/env bash
set -euo pipefail

npm ci --omit=dev --no-audit --no-fund

node - <<'NODE'
const fs = require('node:fs')
const path = require('node:path')

if (process.platform !== 'darwin') {
  throw new Error(`This release targets macOS, got ${process.platform}/${process.arch}`)
}

const packageDir = path.dirname(require.resolve('@fagao-ai/opendal-s3/package.json'))
for (const file of fs.readdirSync(packageDir)) {
  if (file.endsWith('.node') && !file.includes('.darwin-')) {
    fs.rmSync(path.join(packageDir, file))
  }
}

const { Operator } = require('@fagao-ai/opendal-s3')
if (typeof Operator !== 'function') {
  throw new Error('Native download binding is unavailable')
}

if (!fs.existsSync(path.join(packageDir, `opendal_s3.darwin-${process.arch === 'arm64' ? 'arm64' : 'x64'}.node`))) {
  throw new Error(`Missing native binding for darwin/${process.arch}`)
}

console.log('Native download binding OK:', process.platform, process.arch)
NODE
