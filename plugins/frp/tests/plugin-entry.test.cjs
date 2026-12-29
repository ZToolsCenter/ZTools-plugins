const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

test('imported plugin opens bundled UI without a development server', () => {
  const root = path.join(__dirname, '../src-ztools')
  const plugin = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8'))
  const entry = plugin.development?.main || plugin.main
  assert.ok(!/^https?:/.test(entry), 'default import must not depend on localhost Vite')
  assert.ok(fs.existsSync(path.join(root, entry)))
  assert.ok(fs.existsSync(path.join(root, plugin.preload)))
})
