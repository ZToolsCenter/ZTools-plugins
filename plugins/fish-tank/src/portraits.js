(() => {
  'use strict'
  const outlines = [
    'M-32 -5 Q-20 -11 -12 -22 C9 -39 25 -14 35 -5 Q38 -2 40 0 Q39 3 36 3 C20 12 17 26 -1 25 Q-16 24 -32 5Z',
    'M-34 -4 C-10 -14 -9 -19 12 -16 Q31 -14 39 -1 L37 0 L39 2 C36 7 23 16 8 16 Q-9 17 -34 4Z',
    'M-30 -4 Q-8 -15 -7 -25 Q3 -37 16 -18 L33 -1 Q36 1 30 4 Q15 12 5 26 Q-2 31 -12 18 L-30 4Z',
    'M-34 -6 C-16 -14 -10 -21 7 -20 Q25 -20 38 -2 L36 0 L38 2 C32 12 15 18 4 18 Q-7 18 -34 6Z',
  ].map(path => new Path2D(path))
  function oval(ctx, x, y, rx, ry, color, angle = 0) {
    ctx.beginPath()
    ctx.ellipse(x, y, rx, ry, angle, 0, 2 * Math.PI)
    ctx.fillStyle = color
    ctx.fill()
  }
  function fill(ctx, d, paint) {
    const path = new Path2D(d)
    ctx.fillStyle = paint
    ctx.fill(path)
    return path
  }
  function line(ctx, path, paint, width = 0.7) {
    ctx.strokeStyle = paint
    ctx.lineWidth = width
    ctx.stroke(typeof path === 'string' ? new Path2D(path) : path)
  }
  function gradient(ctx, xy, ...stops) {
    const grad = ctx.createLinearGradient(...xy)
    stops.forEach((color, i) => grad.addColorStop(i / (stops.length - 1), color))
    return grad
  }
  // Local coordinates point right. The caudal and pectoral fins oscillate
  // independently so even the stillest fish continues to breathe and hover.
  function fins(ctx, type, main, accent, phase) {
    ctx.save()
    ctx.translate(-29, 0)
    ctx.scale(0.86 + 0.17 * Math.sin(phase), 1 + 0.08 * Math.sin(phase + 0.4))
    ctx.rotate(0.15 * Math.cos(phase))
    const edge = type === 1 ? 24 : type === 2 ? 18 : 15
    const end = type === 1 ? 34 : 26
    const tail = new Path2D()
    tail.moveTo(3, 0)
    tail.quadraticCurveTo(-7, -edge * 0.8, -end, -edge)
    tail.bezierCurveTo(-end + 4, -edge * 0.5, -end + 10, -1, -end + 7, 1)
    tail.quadraticCurveTo(-end + 10, 4, -end, edge)
    tail.quadraticCurveTo(-4, edge * 0.65, 4, 2)
    tail.closePath()
    ctx.fillStyle = gradient(ctx, [0, 0, -end, 0], main, accent, accent + 'c8')
    ctx.fill(tail)
    line(ctx, tail, '#fff8d795')
    ctx.clip(tail)
    ctx.lineWidth = 0.6
    ctx.strokeStyle = '#fffadd59'
    for (let i = -5; i <= 5; i++) {
      ctx.beginPath()
      ctx.moveTo(-3, i / 2)
      ctx.quadraticCurveTo(-end * 0.5, i * edge * 0.13, -end, edge * i / 5)
      ctx.stroke()
    }
    ctx.restore()

    const wing = type === 2 ? 'M-24 -7 Q-2 -32 -16 -49 Q8 -37 14 -11 L0 -3Z' :
      'M-26 -6 Q-14 -29 0 -26 Q16 -23 18 -11Z'
    const dorsal = fill(ctx, wing, gradient(ctx,[0,-9,0,-32], main, accent, accent + 'aa'))
    line(ctx, dorsal, '#fff8dc88')
    ctx.save()
    ctx.scale(1, -0.92)
    ctx.translate(0, 1)
    ctx.fillStyle = gradient(ctx, [0,-13,0,-30], accent, accent + '94')
    ctx.fill(dorsal)
    line(ctx, dorsal, '#fff8d785')
    ctx.restore()
    if (type === 2) {
      line(ctx, 'M10 14 Q1 43 -25 53 M7 13 Q-3 45 -32 49', main + 'cc', 0.85)
    }
  }
  function markings(ctx, f, main, accent) {
    if (f.type === 0) {
      fill(ctx, 'M-18 -29 Q-28 0 -12 30 L-2 30 Q-12 6 -2 -27Z', accent)
      fill(ctx, 'M8 -26 Q0 -3 12 26 L24 17 Q12 8 19 -22Z', accent)
      fill(ctx, 'M21 -20 Q15 3 31 21 L39 15 Q23 4 28 -20Z', '#112d4bde')
      oval(ctx, -16, -8, 5, 5.5, '#fff7cf')
      oval(ctx, -16, -8, 3.9, 4.5, '#102b3d')
    } else if (f.type === 1) {
      fill(ctx, 'M13 -20 Q35 -20 35 -10 Q28 -8 28 -4 Q17 7 11 -4 Q16 -13 8 -12Z', accent)
      fill(ctx, 'M-25 -6 Q-23 -15 -14 -13 Q-6 -19 0 -9 Q4 -5 -1 -1 Q-12 -3 -13 6 Q-23 10 -24 2Z', accent)
      oval(ctx, 6, 11, 8, 5, accent, -0.4)
      oval(ctx,-29,-2,5,3,'#23364bd4')
      oval(ctx, 0,-4,3,4,'#23364bd4')
    } else if (f.type === 2) {
      fill(ctx, 'M-24 -13 Q-28 5 -18 24 L-11 22 Q-15 0 -12 -23Z', accent)
      fill(ctx, 'M-4 -32 Q-9 -7 2 32 L10 25 Q2 -1 7 -30Z', accent)
      fill(ctx, 'M13 -24 Q13 0 25 17 L32 12 Q18 0 20 -17Z', accent)
      line(ctx, 'M-11 -17 Q-14 -4 -9 16 M8 -22 Q5 -4 12 16', '#fff9daaf', 1.2)
    } else {
      fill(ctx, 'M-38 -17 Q-6 -35 24 -21 Q24 -16 13 -9 Q-4 -14 -9 -1 Q-12 7 -33 5Z', '#162654d9')
      fill(ctx, 'M-32 0 Q-25 -7 -7 -12 Q-16 0 -25 6 L-36 9Z', accent)
      line(ctx, 'M-18 -7 Q-7 -19 14 -15', '#a7e7ff99', 1.2)
    }
    if (f.texture) {
      for (let i = 0; i < 64; i++) {
        const strength = parseInt(f.texture[i], 16)
        const x = (i % 8) * 7.5 - 27, y = Math.floor(i / 8) * 6 - 20
        oval(ctx, x + (i % 3), y, 4, 4.5, strength < 8 ? accent + 'aa' : main + 'aa')
        oval(ctx, x, y, 2, 2.5, strength < 8 ? '#12314a25' : '#fffade55')
      }
    }
  }
  function portrait(ctx, f, x, y, size, heading = 1, phase = 0, tilt = 0) {
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(tilt)
    ctx.scale(heading * size / 96, size / 96)
    const main = '#' + f.a, accent = '#' + f.b, outline = outlines[f.type]
    fins(ctx, f.type, main, accent, phase)
    ctx.save()
    ctx.clip(outline)
    ctx.fillStyle = main
    ctx.fillRect(-40,-40,90,80)
    markings(ctx, f, main, accent)
    ctx.fillStyle = gradient(ctx,[0, -23, 0, 25],
      '#fcffef9b', '#fff5cf10', '#ffd88500', '#04234d41', '#f8fff6aa')
    ctx.fillRect(-40,-40,90,80)
    for (let i = 0; i < 28; i++) {
      const n = f.seed + i * 17
      oval(ctx, -24 + n % 39, -13 + (n * 23) % 26, 0.77, 0.65, '#fefff67a')
    }
    line(ctx, 'M-26 -6 Q-1 -28 20 -13', '#ffffff6b', 1.3)
    ctx.restore()
    line(ctx, outline, '#fffadf80')
    line(ctx, 'M14 -8 Q10 4 21 9', '#412e414f', 1.2)
    line(ctx, 'M16 -9 Q12 3 22 8', '#ffffff69')
    ctx.save()
    ctx.translate(11, 3)
    ctx.rotate(0.16 * Math.sin(phase * 1.4))
    const paddle = fill(ctx, 'M1 -2 Q-10 -2 -18 8 Q-12 16 1 1Z',
      gradient(ctx,[0,0,-14,9], main + 'ea', accent + 'be'))
    line(ctx, paddle, '#fff4d1a6')
    line(ctx, 'M0 0 L-11 6 M0 0 L-9 8', '#fff4d199', 0.45)
    ctx.restore()
    const eye = f.type === 2 ? 21 : 24
    oval(ctx, eye, -3.5, 4.3, 4.3, '#30283e55')
    oval(ctx, eye, -3.5, 3.8, 3.8, '#fffde7')
    oval(ctx, eye + 0.5, -3.5, 2.9, 2.9, '#0b2433')
    oval(ctx, eye + 1.35, -4.65, 1.05, 1.05, 'white')
    ctx.restore()
  }
  window.TankPortrait = portrait
})()
