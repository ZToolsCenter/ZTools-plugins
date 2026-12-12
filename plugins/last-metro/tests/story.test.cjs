'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { start, restore, step, variant, decode, unlocked, lines, finished } = require('../src/story.js')

function ride(state, line, first = 0, second = 0) {
  state = step(state, 'ride', line)
  state = step(state, 'choose', first)
  if (line !== 3) {
    state = step(state, 'next')
    state = step(state, 'choose', second)
  }
  assert.ok(finished(line, state.rides[line]))
  return step(state, 'next')
}

test('any route order leads to the hidden station, independent of wall time', () => {
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    let state = start()
    for (const line of order) {
      assert.equal(unlocked(state), false)
      assert.deepEqual(step(state, 'ride', 3), state)
      state = ride(state, line, line % 2, 1)
    }
    assert.ok(unlocked(state))
    assert.equal(step(state, 'ride', 3).active, 3)
    assert.deepEqual(ride(ride(state, 3), 3, 1).album, [2, 8, 2, 3])
  }
})

test('all 12 ticket backs and two endings are collectible and replay is idempotent', () => {
  let state = start()
  for (let line = 0; line < lines.length; line++) {
    const route = lines[line]
    const count = 2 ** route.stations.length
    assert.equal(route.souvenirs.length, count)
    assert.equal(new Set(route.souvenirs).size, count)
    for (let id = 0; id < count; id++) {
      const path = decode(line, id)
      assert.equal(variant(path), id)
      path.forEach((choice, station) => {
        const [prompt, reply] = route.stations[station].paths[choice]
        assert.ok(prompt.length && reply.length)
      })
      state = ride(state, line, ...path)
      assert.equal(state.album[line], 2 ** (id + 1) - 1)
      assert.deepEqual(ride(state, line, ...path), state)
    }
  }
  assert.deepEqual(state.album, [15, 15, 15, 3])
})

test('return to platform, switch line, and resume the first journey without losing the response', () => {
  const initial = start()
  const paused = step(step(initial, 'ride', 1), 'choose', 1)
  const restored = restore(JSON.parse(JSON.stringify(paused)))
  assert.deepEqual(restored, paused)
  const concurrent = step(step(restored, 'home'), 'ride', 2)
  assert.equal(concurrent.active, 2)
  const resumed = step(step(concurrent, 'home'), 'ride', 1)
  assert.deepEqual(resumed.rides[1], { stage: 1, path: [1] })
  assert.deepEqual(resumed.rides[2], { stage: 0, path: [] })
  assert.deepEqual(initial, start())
  assert.deepEqual(step(resumed, 'next').rides[1], { stage: 2, path: [1] })
})

test('saves after each choice round-trip, including a just-issued ticket', () => {
  let state = start()
  for (let line = 0; line < 4; line++) {
    const actions = [['ride', line], ['choose', 0]]
    if (line < 3) actions.push(['next'], ['choose', 1])
    for (const [action, value] of actions) {
      state = step(state, action, value)
      assert.deepEqual(restore(JSON.parse(JSON.stringify(state))), state)
    }
    assert.ok(state.album[line])
    assert.equal(step(state, 'home').rides[line], null)
    state = step(state, 'next')
    assert.equal(state.active, -1)
    assert.deepEqual(restore(JSON.parse(JSON.stringify(state))), state)
  }
})

test('invalid actions, out-of-order choices, and duplicate confirmation do not skip stations', () => {
  const home = start()
  for (const line of [-1, 3, 4, null, undefined, 1.5, '0']) assert.deepEqual(step(home, 'ride', line), home)
  const prompt = step(home, 'ride', 0)
  assert.deepEqual(step(prompt, 'next'), prompt)
  assert.deepEqual(step(prompt, 'ride', 1), prompt)
  for (const option of [2, null, -1, '1', undefined]) assert.deepEqual(step(prompt, 'choose', option), prompt)
  const result = step(prompt, 'choose', 1)
  assert.deepEqual(step(result, 'choose', 0), result)
  assert.deepEqual(step(result, 'unknown'), result)
})

test('restore sanitizes broken local data without losing unrelated valid tickets', () => {
  for (const raw of [null, [], 'broken', { v: 2 }, { ...start(), rides: null }]) {
    assert.deepEqual(restore(raw), start())
  }
  const invalid = {
    v: 1, album: [1, 16, 4, 3], active: 3,
    rides: [{ stage: 1, path: [3] }, { stage: 2, path: [] }, { stage: 9, path: [0] }, { stage: 0, path: [] }]
  }
  assert.deepEqual(restore(invalid), { ...start(), album: [1, 0, 4, 0] })
  const partial = { v: 1, album: [], rides: [{ stage: 3, path: [1, 0] }], active: 0 }
  const state = restore(partial)
  assert.equal(state.album[0], 4)
  assert.equal(state.active, 0)
  assert.deepEqual(restore(state), state)
})
