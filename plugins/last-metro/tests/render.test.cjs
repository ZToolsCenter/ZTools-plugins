'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const vm = require('node:vm')
const { start } = require('../src/story.js')

// Run the actual browser scripts and handlers with just the element methods
// they need. Browser acceptance covers layout, focus and native dialog behavior.
function mount(snapshot) {
  const listeners = {}
  const elements = {}
  const classList = { toggle() {} }
  const document = {
    documentElement: { classList },
    querySelector(id) {
      return elements[id] ||= {
        style: {}, dataset: {}, classList,
        focus() {},
        querySelectorAll() {
          return [...this.innerHTML.matchAll(/<button[^>]*data-primary[^>]*>/g)].map(() => ({ classList }))
        },
        showModal() { this.open = true },
        close() { this.open = false }
      }
    },
    addEventListener(name, handler) { listeners[name] = handler }
  }
  const window = {
    LocalGame: {
      read() { return snapshot },
      save(state) { snapshot = state; return true },
      onActivity(handler) { listeners.activity = handler; handler(true) }
    }
  }
  const context = vm.createContext({ window, document })
  for (const file of ['story.js', 'sky.js', 'train.js', 'stations.js', 'app.js']) {
    vm.runInContext(readFileSync(join(__dirname, '../src', file), 'utf8'), context, { filename: file })
  }
  return {
    ui: elements['#interface'],
    album: elements['#album'],
    activity: listeners.activity,
    snapshot: () => snapshot,
    click(action, value) {
      const token = 'data-action="' + action + '"' + (value === undefined ? '' : ' data-value="' + value + '"')
      const source = elements['#album'].open ? elements['#album'] : elements['#interface']
      assert.ok(source.innerHTML.includes(token), 'Missing control ' + token)
      const button = { dataset: { action, value } }
      listeners.click({ target: { closest() { return button } } })
    }
  }
}

test('single-stop hidden line renders both choices and endings before and after a reload', () => {
  const unlocked = { ...start(), album: [1, 1, 1, 0] }
  const platform = mount(unlocked)
  platform.click('ride', 3)
  assert.match(platform.ui.innerHTML, /坐下吃面/)
  assert.match(platform.ui.innerHTML, /替他报一次站/)
  for (const choice of [0, 1]) {
    const restored = mount(platform.snapshot())
    restored.click('choose', choice)
    assert.match(restored.ui.innerHTML, choice === 0 ? /一碗热汤/ : /有人留灯/)
    assert.match(restored.ui.innerHTML, /结局已收藏/)
    restored.click('next')
    restored.click('album')
    assert.match(restored.album.innerHTML, choice === 0 ? /一碗热汤/ : /有人留灯/)
    restored.click('close')
    assert.match(restored.ui.innerHTML, /选择线路/)
  }
})

test('the interface ignores choices when inactive and renders the next regular station on resume', () => {
  const game = mount(start())
  game.click('ride', 0)
  game.activity(false)
  game.click('choose', 1)
  assert.equal(game.snapshot().rides[0].stage, 0)
  game.activity(true)
  game.click('choose', 1)
  game.click('next')
  assert.match(game.ui.innerHTML, /拉一下灯绳/)
  assert.match(game.ui.innerHTML, /那扇窗的余光/)
  game.click('choose', 1)
  assert.match(game.ui.innerHTML, /窗台与旧钥匙/)
})
