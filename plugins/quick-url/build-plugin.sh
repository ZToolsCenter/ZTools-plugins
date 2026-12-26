#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node --test --test-timeout=10000 test/quick-url.test.js
version=$(node -p "require('./plugin.json').version")
mkdir -p dist/lib
cp plugin.json preload.js app.js styles.css logo.png icon-{open,bookmark,fav,google,bing,baidu}.png dist/
cp lib/{url-parser,bookmarks,dynamic-features,opener,search-engines,clipboard}.js dist/lib/
sed -E "s/\.(css|js|png)\"/.\\1?v=$version\"/g" index.html > dist/index.html
