(function (scope) {
  'use strict'
  const limit = 18
  const origins = ['原生', '照片', '鱼码', '繁育']
  const types = ['蝶鱼', '锦鲤', '燕鱼', '雀鲷']
  const starters = [
    ['日落蝶鱼', 'ffbd38', 'ef6728', 29, 0, 147],
    ['月光燕鱼', 'fcf5e5', '344476', 34, 2, 562],
    ['绯红锦鲤', 'fff4db', 'ec492f', 38, 1, 197],
    ['蓝星雀鲷', '479cff', 'ffd959', 24, 3, 414],
    ['蜜桃燕鱼', 'ff9b77', 'c74457', 25, 2, 99],
    ['薄荷蝶鱼', '5fe7c5', '126a84', 20, 0, 284],
  ]
  function specimen(name, a, b, cm, type, seed, origin) {
    return { name, a, b, cm, type, seed, origin, meals: 0, generation: 1 }
  }
  function fresh() {
    return {
      fish: starters.map(entry => specimen(...entry, '原生')),
      meals: 0, paused: false, births: 0
    }
  }
  const number = (n, min = 0, max = Number.MAX_SAFE_INTEGER) =>
    Number.isSafeInteger(n) && n >= min && n <= max
  const color = value => typeof value === 'string' && /^[a-f\d]{6}$/i.test(value)
  function valid(f) {
    return f && typeof f.name === 'string' && /^[\p{Script=Han}]{1,15}$/u.test(f.name) &&
      color(f.a) && color(f.b) && number(f.cm, 1, 9999) && number(f.seed, 0, 0xffffffff) &&
      number(f.meals) && number(f.generation, 1, 9999) && number(f.type, 0, types.length - 1) &&
      origins.includes(f.origin) &&
      (!f.texture || (typeof f.texture === 'string' && /^[0-9a-f]{64}$/.test(f.texture)))
  }
  function restore(state) {
    if (!Array.isArray(state?.fish)) return fresh()
    const fish = state.fish.filter(valid).slice(0, limit)
    if (!fish.length) return fresh()
    return {
      fish, paused: state.paused === true,
      meals: number(state.meals) ? state.meals : 0,
      births: number(state.births) ? state.births : 0
    }
  }
  function hash(input) {
    let h = 2166136261
    for (let i = 0; i < input.length; i++) h = Math.imul(h ^ input.charCodeAt(i), 16777619)
    return h >>> 0
  }
  function fromCode(value) {
    if (typeof value !== 'string' || value.length > 96) return null
    const match = /^FISH1\|([\p{Script=Han}]{1,15})\|([A-Fa-f0-9]{6})\|([A-Fa-f0-9]{6})\|([1-9]\d{0,3})$/u.exec(value.trim())
    if (!match) return null
    const [, name, a, b, cm] = match
    const seed = hash(match[0])
    return specimen(name, a.toLowerCase(), b.toLowerCase(), Number(cm), seed % 4, seed, '鱼码')
  }
  function append(state, item) {
    if (!valid(item) || state.fish.length >= limit) return false
    state.fish.push(item)
    if (item.origin === '繁育') state.births++
    return true
  }
  function feed(state, index) {
    if (!state.fish[index]) return false
    state.fish[index].meals++
    return true
  }
  function breed(first, second, n) {
    if (!valid(first) || !valid(second) || first === second) return null
    const seed = hash([first.seed, second.seed, n].join('/'))
    const type = seed % 2 ? first.type : second.type
    const title = ['星砂', '暮霞', '珍珠', '琉璃', '浪花', '青岚'][seed % 6]
    const item = specimen(title + types[type], seed & 4 ? first.a : first.b,
      seed & 8 ? second.b : second.a, Math.min(48, Math.max(8, Math.round(
        (first.cm + second.cm) * (0.16 + (seed % 9) * 0.01)
      ))), type, seed, '繁育')
    item.generation = Math.max(first.generation, second.generation) + 1
    const texture = first.texture || second.texture
    if (texture) item.texture = texture
    return item
  }

  function rgbHex(rgb) {
    return rgb.map(n => Math.round(n).toString(16).padStart(2, '0')).join('')
  }
  const distance = (a, b) => a.reduce((d, v, i) => d + (v - b[i]) ** 2, 0)
  const luma = rgb => (rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114) / 255

  // Cluster real 32×32 RGBA samples, and keep an 8×8 value map for the flank.
  // No image path or original image data enters the saved collection.
  function fromPixels(data) {
    if (data?.length !== 32 * 32 * 4) return null
    const pixels = [], blocks = Array.from({ length: 64 }, () => [0, 0])
    for (let i = 0; i < 1024; i++) {
      const k = i * 4
      if (data[k + 3] < 36) continue
      const rgb = [data[k], data[k + 1], data[k + 2]]
      pixels.push(rgb)
      const cell = blocks[Math.floor(i / 128) * 8 + Math.floor((i % 32) / 4)]
      cell[0] += luma(rgb)
      cell[1]++
    }
    if (!pixels.length) return null
    const center = pixels[0]
    const farthest = (best, rgb) => distance(center, rgb) > distance(center, best) ? rgb : best
    let colors = [center, pixels.reduce(farthest)]
    for (let j = 0; j < 5; j++) {
      const groups = [[0, 0, 0, 0], [0, 0, 0, 0]]
      for (const rgb of pixels) {
        const g = groups[distance(rgb, colors[0]) <= distance(rgb, colors[1]) ? 0 : 1]
        for (let c = 0; c < 3; c++) g[c] += rgb[c]
        g[3]++
      }
      colors = groups.map((g, i) => g[3] ? g.slice(0, 3).map(c => c / g[3]) : colors[i])
    }
    const texture = blocks.map(([sum, count]) =>
      Math.round(15 * (count ? sum / count : 0.5)).toString(16)).join('')
    const [a, b] = colors.map(rgbHex)
    const seed = hash(a + b + texture), type = seed % 4
    const title = ['晨雾', '花火', '星河', '白露', '虹彩', '云朵'][seed % 6]
    return { ...specimen(title + types[type], a, b, 24 + seed % 17, type, seed, '照片'), texture }
  }

  const api = { limit, fresh, restore, fromCode, fromPixels, feed, append, breed }
  if (typeof module === 'object' && module.exports) module.exports = api
  if (scope) scope.TankCollection = api
})(typeof window !== 'undefined' ? window : null)
