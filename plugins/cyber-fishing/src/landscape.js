// Static layers are painted once for each location. All geometry is on a 280-row grid.
(function () {
  'use strict'

  const palettes = [
    {
      sky: ['#373368', '#905192', '#e57483', '#ff9a68', '#ffd580', '#ffeda0'],
      clouds: ['#593e76', '#ae507c', '#ffb584'], sun: '#fff9bc', glow: '#ffc64a',
      mountains: ['#dd797d', '#b55f79', '#754575', '#402f5d', '#272343'],
      lake: ['#f99576', '#bf647b', '#764a79', '#403566', '#241f46', '#171934'],
      shine: ['#fff8bc', '#ffd784', '#ffaf78', '#ff9478'], edge: '#181733'
    },
    {
      sky: ['#101942', '#263584', '#4656ae', '#678fda', '#80c8e8', '#bfdaf2'],
      clouds: ['#253271', '#4461ad', '#889de1'], sun: '#eafcff', glow: '#80d5ff',
      mountains: ['#728add', '#5065b6', '#384b8c', '#26366e', '#191e47'],
      lake: ['#63afd8', '#4787c7', '#3663ac', '#243678', '#191e52', '#101533'],
      shine: ['#efffff', '#abf2ff', '#85d8ff', '#9fa8ff'], edge: '#10142e'
    },
    {
      sky: ['#172a4b', '#235469', '#3d8285', '#7cb9a5', '#ffbb88', '#fff6a7'],
      clouds: ['#28556c', '#528987', '#ffcc96'], sun: '#fff4b0', glow: '#ffe581',
      mountains: ['#a1af95', '#5b9589', '#317071', '#21495b', '#173244'],
      lake: ['#edb684', '#63a19a', '#358387', '#1a5163', '#153449', '#101f34'],
      shine: ['#fff9b9', '#ffe195', '#ffd392', '#a8efc2'], edge: '#102238'
    }
  ]

  function seeded(seed) {
    return () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296)
  }

  function paint(canvas) {
    const c = canvas.getContext('2d')
    c.imageSmoothingEnabled = false
    function rect(x, y, w, h, color) {
      c.fillStyle = color
      c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h))
    }
    function oval(x, y, rx, ry, color) {
      for (let j = -ry; j <= ry; j++) {
        const r = Math.round(rx * Math.sqrt(1 - (j / ry) ** 2))
        rect(x - r, y + j, r * 2 + 1, 1, color)
      }
    }
    function line(x1, y1, x2, y2, color, weight = 1) {
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1))))
      for (let i = 0; i <= steps; i++) {
        rect(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps, weight, weight, color)
      }
    }
    function gradient(start, end, colors) {
      const g = c.createLinearGradient(0, start, 0, end)
      colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color))
      rect(0, start, canvas.width, end - start, g)
    }
    return { c, rect, oval, line, gradient }
  }

  function world(w, id) {
    const bg = document.createElement('canvas')
    bg.width = w
    bg.height = 280
    const { c, rect, oval, line, gradient } = paint(bg)
    const p = palettes[id]
    const r = seeded(40 + id)
    const horizon = 143
    const sunX = Math.round(w * 0.586)
    const sunY = [99, 75, 107][id]
    const sunR = [28, 22, 24][id]

    gradient(0, horizon, p.sky)
    const halo = c.createRadialGradient(sunX, sunY, sunR, sunX, sunY, 87)
    halo.addColorStop(0, p.glow + 'b5')
    halo.addColorStop(1, p.glow + '00')
    rect(0, 0, w, horizon, halo)
    for (let i = 0; i < (id === 1 ? 160 : 46); i++) {
      const x = r() * w
      const y = r() * 70
      rect(x, y, 1, 1, r() > 0.4 ? '#fff9dfad' : '#fff7e166')
      if (i % 14 === 0) {
        rect(x - 1, y, 3, 1, '#fffbd8aa')
        rect(x, y - 1, 1, 3, '#fffbd8aa')
      }
    }
    for (let offset = -sunR; offset <= sunR; offset++) {
      if (id !== 1 && [5, 11, 12, 18, 19, 25, 26].includes(offset)) continue
      const radius = Math.round(Math.sqrt(sunR ** 2 - offset ** 2))
      rect(sunX - radius, sunY + offset, 2 * radius + 1, 1, p.sun)
    }
    if (id === 1) {
      oval(sunX + 10, sunY - 7, 5, 4, '#ccf1ff')
      oval(sunX - 8, sunY + 7, 6, 5, '#d4f2fe')
      oval(sunX + 3, sunY + 11, 3, 2, '#d4f2fe')
    }

    function cloud(x, y, length, height) {
      const lobes = Array.from({ length: 9 }, () => [r() * length, (0.1 + r() * 0.9) * height, 4 + r() * 14])
      const ink = y < 45 ? p.clouds[0] : p.clouds[1]
      for (let dx = -14; dx < length + 14; dx++) {
        let h = 0
        for (const [start, peak, radius] of lobes) {
          h = Math.max(h, peak * (1 - ((dx - start) / radius) ** 2))
        }
        const base = Math.floor(Math.sin(dx * 0.08) * 1.4)
        if (h > 0) {
          rect(x + dx, y - h, 1, h + base + 1, ink)
          rect(x + dx, y + base, 1, 1, p.clouds[2])
        }
      }
      for (let i = 0; i < 13; i++) {
        rect(x + r() * (length + 20) - 18, y + r() * 6, 2 + r() * 18, 1, i % 3 ? ink : p.clouds[2])
      }
    }
    c.globalAlpha = 0.82
    cloud(-10, 43, w * 0.22, 21)
    cloud(w * 0.26, 57, w * 0.1, 7)
    cloud(w * 0.74, 37, w * 0.28, 15)
    cloud(w * 0.83, 70, w * 0.2, 12)
    c.globalAlpha = 0.62
    cloud(w * 0.12, 83, w * 0.22, 11)
    cloud(w * 0.66, 95, w * 0.2, 5)
    for (let i = 0; i < 60; i++) {
      rect(w * r(), 66 + r() * 51, 3 + r() * 30, 1, i % 4 ? p.clouds[2] : p.sun)
    }
    c.globalAlpha = 1

    function pine(x, bottom, h, color) {
      rect(x, bottom - h, 1, h + 1, color)
      for (let i = 1; i < h - 1; i += 1) {
        const len = Math.floor((i + 2) * (0.09 + 0.15 * r()))
        rect(x - len, bottom - h + i, len * 2 + 1, 1, color)
      }
    }
    function ridge(points, layer, trees) {
      let section = 1
      const color = p.mountains[layer]
      for (let x = 0; x < w; x++) {
        while (x / w > points[section][0]) section++
        const [a, h1] = points[section - 1]
        const [b, h2] = points[section]
        const rock = Math.sin(x / 3.9) + Math.sin(x / 7.7) + Math.sin(x / 1.4) * 0.7
        const y = Math.round(h1 + (h2 - h1) * (x / w - a) / (b - a) + rock + r() * 1.5)
        if (y > horizon) continue
        rect(x, y, 1, horizon - y + 1, color)
        if (trees && r() < 0.35) pine(x, y + 1, 3 + Math.floor(r() * trees), color)
        if (layer < 2 && id === 1) rect(x, y, 1, Math.max(0, (100 - y) * r() * 0.45), '#b9c8ff')
      }
    }
    ridge([[0, 87], [.13, 108], [.24, 90], [.3, 100], [.36, 96], [.51, 125], [.6, 133], [.75, 114], [.92, 80], [1, 98]], 0)
    ridge([[0, 107], [.12, 98], [.21, 117], [.32, 108], [.48, 130], [.62, 140], [.81, 105], [.92, 119], [1, 95]], 1)
    ridge([[0, 89], [.12, 109], [.19, 116], [.23, 114], [.34, 132], [.49, 139], [.62, 148], [.79, 118], [1, 98]], 2, 5)
    ridge([[0, 111], [.14, 124], [.33, 143], [.68, 151], [.8, 126], [.9, 129], [1, 103]], 3, 8)
    ridge([[0, 124], [.18, 143], [.67, 158], [.79, 133], [.85, 129], [.93, 132], [1, 117]], 4, 10)

    // A hand-drawn lighthouse with changing stripes silhouetted against the sunset.
    const towerX = Math.round(w * 0.818)
    const towerY = 83
    const near = p.mountains[4]
    for (let j = 0; j < 42; j++) {
      const width = Math.floor(j / 11) + 4
      const red = (j >= 12 && j < 21) || j > 30
      rect(towerX - width, towerY + j, width * 2 + 1, 1, near)
      rect(towerX - width + 1, towerY + j, width, 1, red ? '#bc515f' : p.clouds[2])
      rect(towerX, towerY + j, width - 1, 1, red ? '#733858' : p.mountains[2])
    }
    rect(towerX - 6, towerY + 1, 13, 2, near)
    rect(towerX - 4, towerY - 5, 9, 7, near)
    rect(towerX - 3, towerY - 4, 6, 4, '#fff8a7')
    rect(towerX, towerY - 4, 1, 4, near)
    for (let j = 0; j < 5; j++) rect(towerX - j - 1, towerY - 9 + j, j * 2 + 3, 1, near)
    rect(towerX, towerY - 14, 1, 6, near)
    rect(towerX, towerY - 14, 6, 3, '#fa804b')
    for (const dy of [6, 15, 24]) rect(towerX - 2, towerY + dy, 2, 3, near)
    for (let i = 0; i < 3; i++) {
      const x = towerX + [6, -18, 20][i]
      const y = towerY + [31, 38, 34][i]
      rect(x, y, 12, 10, near)
      for (let j = 0; j < 5; j++) rect(x - 1 + j, y - j, 14 - j * 2, 1, near)
      rect(x + 2, y + 2, 2, 3, '#ffcf7f')
      rect(x + 7, y + 2, 2, 3, '#ffcf7f')
    }
    for (let x = 0; x < w; x++) {
      if (x < w * .28 || x > w * .72) {
        if (r() < 0.12) rect(x, 138 + r() * 3, 2, 1, '#ffcb7d')
      }
    }

    gradient(horizon, 280, p.lake)
    // Broken mirrored shore on the lake.
    for (let j = 0; j < 103; j++) {
      const offset = Math.round(Math.sin(j * 4.78) * (j / 7 + 1) + (r() - .5) * 4)
      c.globalAlpha = (1 - j / 105) * 0.65
      c.drawImage(bg, 0, horizon - 1 - Math.floor(j * .63), w, 1, offset, horizon + j, w, 1)
    }
    c.globalAlpha = 1
    rect(0, horizon, w, 1, p.shine[1] + 'a9')
    for (let j = 0; j < 1250; j++) {
      const y = r() * 136
      const x = r() * w
      const shade = x < w * .29 || x > w * .8 ? near : p.lake[Math.floor(1 + r() * 4)]
      rect(x, horizon + 1 + y, 1 + r() * (5 + y / 10), 1, shade + (j % 5 ? '46' : '94'))
    }
    const flecks = Array.from({ length: 375 }, (_, i) => {
      const d = r() ** 1.5
      const y = horizon + d * 121
      const path = i < 205
      const x = path ? sunX + (r() - .5) * (33 + d * 84) : r() * w
      return { x, y, path, length: 1 + r() * (path ? 15 : 12), phase: r() * 8, shade: Math.floor(d * 3.98) }
    })
    return { bg, w, id, p, flecks, towerX }
  }

  window.FishingLandscape = { world, paint, seeded }
})()
