#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node --test --test-timeout=10000 test/calc.test.js
version=$(node -p "require('./plugin.json').version")
mkdir -p dist/lib
cp plugin.json preload.js app.js styles.css logo.png dist/
cp lib/{calculator,matcher,history}.js dist/lib/
sed -E "s/\.(css|js|png)\"/.\\1?v=$version\"/g" index.html > dist/index.html
