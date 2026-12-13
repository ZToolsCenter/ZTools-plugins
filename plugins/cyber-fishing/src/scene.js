(function () {
  'use strict'
  const { world, paint, seeded } = window.FishingLandscape
  const ink = '#231c37'
  const atan = Math.PI * 2

  function foreground({ w, p }) {
    const edge = document.createElement('canvas')
    edge.width = w
    edge.height = 280
    const { rect, oval, line } = paint(edge)
    const r = seeded(51)
    for (const sign of [-1, 1]) {
      const side = sign === -1 ? w : 0
      for (let i = 0; i < w * .2; i++) {
        const x = side + sign * i
        const y = 246 + i * 40 / (w * .2) + Math.sin(i / 7) * 4
        rect(x, y, 1, 32, p.edge)
        if (r() < .15) {
          oval(x, y, 12, 4, p.edge)
          rect(x - sign * 6, y - 4, 5, 1, p.mountains[3])
        }
        const h = r() * Math.max(14, 57 - i * .55)
        const dx = Math.floor((r() - .4) * 18)
        line(x, y + 1, x + dx, y - h, p.edge)
        if (r() < .12) {
          line(x + dx, y - h - 1, x + dx * 1.1, y - h - 8, p.edge, 2)
          rect(x + dx + 1, y - h - 8, 1, 3, p.clouds[2])
        } else {
          line(x, y + 1, x + dx * 1.6, y - h / 2, p.edge, 2)
        }
      }
    }
    return edge
  }

  function boat(draw, pos, time, active, casting, bite) {
    const { c, rect, oval, line } = draw
    const x = Math.round(pos.w * 0.295 + Math.sin(time * .5) * 2)
    const y = Math.round(185 + Math.cos(time * 2.5) * 1.2)
    c.save()
    c.translate(x, y)
    // Reflected hull and lamp
    for (let j = 1; j < 21; j += 2) {
      const dx = Math.sin(time * 3 + j * 7) * 5
      rect(-33 + j + dx, j, 66 - j * 2, 1, '#221c3abe')
      rect(-27 + dx, j, 5, 1, '#ffc768a6')
    }
    const tipX = active ? 48 - Math.sin(casting * Math.PI * 2) * 14 : 42
    const tipY = active ? (bite ? -25 : -33) - Math.sin(casting * Math.PI) * 26 : -46
    const rodX = Math.round((tipX + 8) / 2)
    const rodY = Math.round((tipY - 20) / 2) - (bite ? 9 : 3)
    line(7, -18, rodX, rodY, ink, 2)
    line(rodX, rodY, tipX, tipY, ink)
    rect(tipX, tipY, 2, 2, '#ffdb99')
    if (!active) {
      line(tipX, tipY + 2, tipX, -17, '#fffbd7cb')
      rect(tipX - 1, -19, 3, 4, '#fc5844')
      rect(tipX - 1, -16, 3, 2, '#fffea3')
    }

    // Angler in a straw hat, scarf, navy coat and boots.
    rect(-8, -15, 21, 6, ink)
    rect(9, -13, 7, 5, ink)
    rect(-10, -23, 15, 13, ink)
    rect(-8, -23, 10, 10, '#3e4361')
    rect(-7, -22, 5, 7, '#606484')
    rect(1, -21, 10, 4, ink)
    rect(7, -21, 4, 3, '#ffb376')
    rect(-8, -32, 13, 11, ink)
    rect(-2, -30, 8, 7, '#f9a16a')
    rect(3, -29, 2, 3, ink)
    rect(-9, -37, 14, 6, ink)
    rect(-7, -38, 11, 4, '#ffcf73')
    rect(-10, -35, 17, 2, '#da7748')
    rect(-13, -33, 24, 3, ink)
    rect(-13, -33, 24, 1, '#ffe187')
    rect(-8, -24, 13, 3, '#f0543f')
    line(-7, -23, -14, -20, '#f8543e', 2)
    line(-14, -20, -22, -21 + Math.sin(time * 4) * 2, '#f8543e', 2)

    // Bait box and lantern
    rect(-22, -16, 10, 7, '#62334a')
    rect(-22, -16, 11, 2, '#eca350')
    rect(-31, -25, 2, 17, ink)
    rect(-31, -25, 8, 1, ink)
    rect(-27, -24, 1, 3, ink)
    rect(-29, -22, 6, 7, ink)
    rect(-28, -21, 4, 5, '#ffad3d')
    rect(-27, -20, 2, 3, '#ffff99')
    const lamp = c.createRadialGradient(-26, -19, 1, -26, -19, 14)
    lamp.addColorStop(0, '#ffcd4dab')
    lamp.addColorStop(1, '#ff8e4300')
    rect(-41, -34, 30, 30, lamp)
    for (let j = 0; j < 11; j++) {
      const left = -40 + Math.round(j * 1.15)
      const right = 42 - Math.round(j * 1.36)
      rect(left, j - 11, right - left, 1, ink)
      if (j === 1) rect(left + 1, j - 11, right - left - 2, 1, '#ffc470')
      if (j === 3 || j === 4) rect(left + 2, j - 11, right - left - 5, 1, '#a84b46')
      if (j === 6) rect(left + 2, j - 11, 55, 1, '#663645')
    }
    line(29, -10, 44, -14, ink, 2)
    rect(-42, -13, 6, 2, ink)
    rect(-37, 0, 68, 1, '#ffb88899')
    rect(32, 1, 12, 1, '#ffc4a5')
    rect(-48, 2, 19, 1, '#ffdea3a3')
    c.restore()
    return [x + tipX, y + tipY]
  }

  function float(draw, pos, tip, time, casting, bite) {
    const { rect, oval, line } = draw
    const targetX = pos.w * .635 + Math.sin(time) * 2
    const targetY = 195 + Math.sin(time * (bite ? 20 : 3)) * (bite ? 2 : 1)
    const x = Math.round(tip[0] + (targetX - tip[0]) * casting)
    const y = Math.round(tip[1] + (targetY - tip[1]) * casting - Math.sin(casting * Math.PI) * 50)
    const midX = (x + tip[0]) / 2
    const midY = (y + tip[1]) / 2 + (bite ? 0 : 4)
    line(tip[0], tip[1], midX, midY, '#fffce6c9')
    line(midX, midY, x, y - 5, '#fffce6c9')
    if (casting === 1) {
      for (const phase of [0, .5]) {
        const t = (time * (bite ? 1.9 : .72) + phase) % 1
        const radius = 6 + Math.floor(t * 18)
        for (let i = 0; i < radius * 3; i++) {
          const angle = i / (radius * 3) * atan
          if (Math.abs(Math.sin(angle)) < .3) continue
          rect(x + Math.cos(angle) * radius, 195 + Math.sin(angle) * radius * .21, 1, 1, bite ? '#fff7b7' : '#ffddac9c')
        }
      }
    }
    oval(x, y - 3, 3, 4, ink)
    rect(x - 2, y - 6, 5, 4, '#ff503c')
    rect(x - 2, y - 3, 5, 2, '#fff8c8')
    if (bite) {
      rect(x - 4, y - 32, 9, 14, ink)
      rect(x - 4, y - 17, 9, 7, ink)
      rect(x - 2, y - 30, 5, 10, '#ffdc55')
      rect(x - 2, y - 15, 5, 3, '#ffdc55')
      line(x - 10, y - 5, x - 14, y - 10, '#fff8c8', 2)
      line(x + 9, y - 5, x + 13, y - 10, '#fff8c8', 2)
    }
  }

  function render(canvas) {
    let pos, front
    const draw = paint(canvas)
    const { c, rect, line } = draw
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    return (id, clock, phase, elapsed) => {
      // ZTools may report visibility before the window has a layout. Retry next frame.
      const { clientWidth, clientHeight } = canvas
      if (clientWidth <= 0 || clientHeight <= 0) return
      const w = Math.max(293, Math.min(640, Math.round(clientWidth / clientHeight * 280)))
      if (!pos || pos.w !== w || pos.id !== id) {
        canvas.width = w
        canvas.height = 280
        c.imageSmoothingEnabled = false
        pos = world(w, id)
        front = foreground(pos)
      }
      const t = reduced.matches ? 0 : clock / 1000
      c.drawImage(pos.bg, 0, 0)
      for (const fleck of pos.flecks) {
        const { x, y, path, length, phase, shade } = fleck
        const wave = Math.sin(t * 2.6 + phase + y)
        c.globalAlpha = (path ? .66 : .32) * (.6 + .4 * wave)
        rect(x + wave * 2, y, length * (.78 + wave * .22), 1, pos.p.shine[shade])
      }
      c.globalAlpha = 1
      for (let i = 0; i < 5; i++) {
        const x = (t * 4 + w * .35 + i * 12) % (w + 16) - 8
        const y = 68 - Math.sin(t * .65 + i) * 4 - Math.sin(i) * 5
        const dy = 1.5 + Math.sin(t * 3 + i) * 1.5
        line(x - 3, y - dy, x, y, pos.p.mountains[3])
        line(x + 3, y - dy, x, y, pos.p.mountains[3])
      }
      if (id !== 0) {
        for (let i = 1; i <= 65; i++) {
          const x = (i * 43.61 + 4 * Math.sin(i + t)) % w
          const y = id === 1 ? (i * 22.9 + t * 9) % 280 : 126 + (i * 72.1) % 132 + 4 * Math.cos(i + t)
          rect(x, y, 1, 1, id === 1 ? '#ffffffa0' : '#faff82')
          if (id === 2 && Math.sin(i + t) > .2) rect(x - 1, y - 1, 3, 3, '#faff824a')
        }
      }
      const active = phase !== 'idle'
      const bite = phase === 'bite'
      const casting = reduced.matches ? 1 : Math.min(1, elapsed / 520)
      const tip = boat(draw, pos, t, active, casting, bite)
      if (active) float(draw, pos, tip, t, casting, bite)
      c.drawImage(front, 0, 0)
    }
  }
  window.FishingScene = render
})()
