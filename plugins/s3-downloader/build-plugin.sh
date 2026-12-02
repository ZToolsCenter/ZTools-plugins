#!/usr/bin/env bash
set -euo pipefail

npm ci --omit=dev --no-audit --no-fund

node - <<'NODE'
if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error(`This release targets macOS Apple Silicon, got ${process.platform}/${process.arch}`)
}

const { Operator } = require('opendal')
if (typeof Operator !== 'function') {
  throw new Error('Native download binding is unavailable')
}

console.log('Native download binding OK:', process.platform, process.arch)
NODE
