const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const script = fs.readFileSync(path.join(__dirname, '../runtime.js'), 'utf8')

function bucket() {
  const contents = new Map()
  return {
    getItem: key => contents.get(key) ?? null,
    setItem: (key, value) => { contents.set(key, value) }
  }
}

function boot({ db, web = bucket(), launch } = {}) {
  const events = {}
  const bind = (name, fn) => { events[name] = fn }
  const document = { hidden: false, addEventListener: bind }
  const window = {
    addEventListener: bind,
    localStorage: web,
    ztools: db && {
      dbStorage: db,
      onPluginEnter(fn) { events.enter = fn; if (launch) fn(launch) },
      onPluginOut(fn) { events.leave = fn }
    }
  }
  vm.runInNewContext(script, { window, document })
  return { game: window.LocalGame, events, document }
}

test('browser preview restores a snapshot without retaining references', () => {
  const web = bucket()
  const { game } = boot({ web })
  assert.equal(game.read(null), null)
  const progress = { items: [1, 2] }
  assert.equal(game.save(progress), true)
  progress.items.pop()
  assert.equal(boot({ web }).game.read(null).items.length, 2)
})

test('a failed native save never masks the newer web fallback on reopen', () => {
  const db = bucket(), web = bucket()
  const { game } = boot({ db, web })
  assert.equal(game.save({ score: 1 }), true)
  const write = db.setItem
  db.setItem = () => ({ error: 'write failed' })
  assert.equal(game.save({ score: 2 }), true)
  db.setItem = write
  const again = boot({ db, web }).game
  assert.equal(again.read(null).score, 2)
  assert.equal(again.save({ score: 3 }), true)
  assert.equal(boot({ db, web }).game.read(null).score, 3)
  assert.equal(boot({ db }).game.read(null).score, 3)
})

test('malformed data, blocked storage and cyclic state are non-fatal', () => {
  const web = { getItem: () => '{', setItem: () => { throw Error('quota') } }
  const db = { getItem: () => { throw Error('blocked') }, setItem: () => false }
  const { game } = boot({ web, db })
  assert.equal(game.read('empty'), 'empty')
  assert.equal(game.save({ test: true }), false)
  const data = {}
  data.data = data
  assert.equal(game.save(data), false)
})

test('visibility and ZTools must both be active to resume', () => {
  const { game, events, document } = boot({ db: bucket() })
  const seen = []
  const stop = game.onActivity(active => seen.push(active))
  events.leave()
  document.hidden = true
  events.visibilitychange()
  events.enter()
  document.hidden = false
  events.visibilitychange()
  events.pagehide()
  events.pageshow({ persisted: true })
  stop()
  events.leave()
  assert.deepEqual(seen, [true, false, true, false, true])
})

test('buffer the launch image once and reject remote or non-raster sources', () => {
  const launch = { type: 'img', payload: 'data:image/png;base64,AA==' }
  const { game, events } = boot({ db: bucket(), launch })
  const seen = []
  game.onImage(src => seen.push(src))()
  game.onImage(src => seen.push(src))
  events.enter({ type: 'img', payload: 'https://example.invalid/x.png' })
  events.enter({ type: 'img', payload: 'data:image/svg+xml;base64,c3Zn' })
  events.enter({ type: 'text', payload: launch.payload })
  events.enter({ type: 'img', payload: 'data:image/jpeg;base64,AAAA' })
  assert.deepEqual(seen, [launch.payload, 'data:image/jpeg;base64,AAAA'])
})
