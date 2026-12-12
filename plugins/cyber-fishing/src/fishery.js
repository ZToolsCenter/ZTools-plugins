(function (root) {
  'use strict'

  const waters = [
    { name: '落霞湾', hint: '暖风掠过灯塔，鱼群正在浅湾觅食。' },
    { name: '月松湖', hint: '雪落松林，月光下闪过一片银鳞。' },
    { name: '流萤泽', hint: '雾起芦荡，萤火照亮了隐秘的河汊。' }
  ]

  const species = [
    ['红鳍鲤', 'dd5c40', 'ffe59a', 18, 39, '鲤'],
    ['蜜柑鲷', 'f39d26', 'fff9ad', 12, 27, '鲷'],
    ['晚霞鳟', 'bf5388', 'ffc686', 32, 56, '鳟'],
    ['流金龙睛', 'e47714', 'fff6a7', 40, 72, '龙'],
    ['雪线鳟', '5b8cca', 'defffc', 18, 46, '鳟'],
    ['月光鲷', '857ee1', 'f1e6ff', 14, 33, '鲷'],
    ['蓝晶鲤', '2369ae', '8effef', 27, 53, '鲤'],
    ['冰河银龙', '6590ed', 'fff8ff', 52, 98, '龙'],
    ['青苔鲷', '469758', 'e4fc7d', 10, 25, '鲷'],
    ['斑竹鲤', '368a82', 'f2f79c', 20, 42, '鲤'],
    ['孔雀鳟', '5473b8', '93ffde', 34, 61, '鳟'],
    ['萤火游龙', '0aa08a', 'f5ff85', 46, 84, '龙']
  ].map(([name, main, accent, min, max, shape], id) => ({
    id, name, main, accent, min, max, shape, tier: id % 4, water: Math.floor(id / 4)
  }))
  const tiers = ['常见', '少见', '稀有', '传说']
  const slot = n => Number.isInteger(n) && n >= 0 && n < waters.length
  const book = raw => ({
    water: slot(raw?.water) ? raw.water : 0,
    sound: raw?.sound === true,
    catches: species.map(({ id, min, max }) => {
      const record = raw?.catches?.[id]
      if (!record || !Number.isSafeInteger(record.count) || record.count < 1 ||
        !Number.isInteger(record.best) || record.best < min || record.best > max) return null
      return { count: Math.min(record.count, 9999999), best: record.best }
    })
  })

  function cast(water, random = Math.random) {
    if (!slot(water)) throw new RangeError('水域不存在')
    const roll = random()
    const tier = roll < 0.48 ? 0 : roll < 0.79 ? 1 : roll < 0.95 ? 2 : 3
    const fish = species[water * 4 + tier]
    return {
      fish,
      size: fish.min + Math.floor(random() * (fish.max - fish.min + 1)),
      biteAt: 2050 + Math.floor(random() * 1850),
      window: 2900 - tier * 220
    }
  }

  function phase(cast, elapsed) {
    if (!cast) return 'idle'
    if (elapsed < 520) return 'casting'
    if (elapsed < cast.biteAt) return 'waiting'
    return elapsed < cast.biteAt + cast.window ? 'bite' : 'gone'
  }

  function reel(book, cast, elapsed) {
    const timing = phase(cast, elapsed)
    if (timing !== 'bite') return { timing }
    const { fish, size } = cast
    const record = book.catches[fish.id]
    book.catches[fish.id] = {
      count: Math.min(9999999, (record?.count || 0) + 1),
      best: Math.max(record?.best || 0, size)
    }
    return { timing, fish, size, first: !record, personalBest: record && size > record.best }
  }

  function fishCode({ fish, size }) {
    return ['FISH1', fish.name, fish.main, fish.accent, size].join('|')
  }

  const api = { waters, species, tiers, book, cast, phase, reel, fishCode }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  if (root) root.Fishery = api
})(typeof window === 'undefined' ? null : window)
