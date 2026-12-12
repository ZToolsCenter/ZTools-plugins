const { test } = require('node:test')
const assert = require('node:assert/strict')
const { species, book, cast, phase, reel, fishCode } = require('../src/fishery.js')

function toss(water, ...values) {
  return cast(water, () => values.shift() ?? 0)
}

test('四档鱼种只出现在各自水域，长度包含两端，鱼码保留颜色和长度', () => {
  for (const fish of species) {
    const chance = [0, 0.48, 0.79, 0.95][fish.tier]
    const smallest = toss(fish.water, chance, 0)
    const biggest = toss(fish.water, chance, 0.999999)
    assert.equal(smallest.fish.id, fish.id)
    assert.equal(smallest.size, fish.min)
    assert.equal(biggest.size, fish.max)
    assert.match(fishCode(biggest), /^FISH1\|[\u4e00-\u9fff]+\|[a-f\d]{6}\|[a-f\d]{6}\|\d+$/)
  }
  assert.equal(fishCode({ fish: species[0], size: 34 }), 'FISH1|红鳍鲤|dd5c40|ffe59a|34')
  assert.throws(() => cast(3), RangeError)
})

test('抛投、等待、咬钩和错过均按真实活动时长判定，只在窗口内计入收获', () => {
  const diary = book()
  const line = toss(1, 0.95)
  assert.equal(phase(null, 0), 'idle')
  assert.equal(phase(line, 519), 'casting')
  assert.equal(phase(line, 520), 'waiting')
  assert.equal(reel(diary, line, line.biteAt - 1).timing, 'waiting')
  assert.equal(reel(diary, line, line.biteAt + line.window).timing, 'gone')
  assert.equal(diary.catches.filter(Boolean).length, 0)
  assert.equal(reel(diary, line, line.biteAt).first, true)
  assert.equal(phase(line, line.biteAt + line.window - 1), 'bite')
  assert.equal(diary.catches[7].count, 1)
})

test('同种鱼保留最长纪录、尾数和音效选择，跨存档恢复', () => {
  const diary = book({ water: 2, sound: true })
  for (const roll of [0.2, 0.9, 0.1]) {
    const line = toss(2, 0.8, roll)
    const catchInfo = reel(diary, line, line.biteAt + 100)
    assert.equal(Boolean(catchInfo.personalBest), roll === 0.9)
  }
  assert.deepEqual(diary.catches[10], { count: 3, best: 59 })
  assert.deepEqual(book(JSON.parse(JSON.stringify(diary))), diary)
})

test('损坏存档只丢弃无效的条目，保持已收集物种', () => {
  const diary = book({ water: -1, sound: 1, catches: [
    { count: 2, best: 38 }, { count: -1, best: 20 }, { count: 2, best: 98 }
  ] })
  assert.equal(diary.water, 0)
  assert.equal(diary.sound, false)
  assert.equal(diary.catches.length, 12)
  assert.equal(diary.catches.filter(Boolean).length, 1)
  assert.deepEqual(diary.catches[0], { count: 2, best: 38 })
})
