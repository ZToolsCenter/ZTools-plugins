(() => {
  'use strict'
  // The background is painted once per resize. Positions use a 900 × 600 artboard.
  function paint(ctx, width, height) {
    let seed = 713
    const r = () => (seed = seed * 16807 % 2147483647) / 2147483647
    const tau = Math.PI * 2
    const stops = (g, colors) => {
      colors.forEach((c, i) => g.addColorStop(i / (colors.length - 1), c))
      return g
    }
    const grad = (y, end, ...colors) => stops(ctx.createLinearGradient(0,y,0,end), colors)
    const dot = (x,y,w,h,fill,angle=0) => {
      ctx.beginPath()
      ctx.ellipse(x,y,w,h,angle,0,tau)
      ctx.fillStyle = fill
      ctx.fill()
    }
    function shape(d, color) {
      ctx.fillStyle = color
      ctx.fill(new Path2D(d))
    }
    ctx.save()
    ctx.scale(width / 900, height / 600)
    ctx.fillStyle = grad(0,600,'#38b6c4','#1386a5','#06658d','#073b61','#0b2f50')
    ctx.fillRect(0,0,900,600)
    const halo = ctx.createRadialGradient(440, -50, 5, 440, -50, 570)
    ctx.fillStyle = stops(halo, ['#e0ffea', '#76e8dc99', '#0abbc000'])
    ctx.fillRect(0,0,900,600)
    // Diffuse, alternating shafts of daylight.
    ctx.save()
    ctx.globalCompositeOperation = 'screen'
    for (let i = 0; i < 43; i++) {
      const x = 120 + r() * 700, w = 3 + r() ** 3 * 52, shift = (x - 625) * 0.63 - 24
      ctx.globalAlpha = 0.025 + r() * 0.07
      ctx.fillStyle = grad(0,300 + r() * 280,'#c7fff5','#83f6f100')
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x + w, 0)
      ctx.lineTo(x + shift + w * 2.3, 600)
      ctx.lineTo(x + shift, 600)
      ctx.fill()
    }
    for (let i = 0; i < 230; i++) {
      const x = r() * 940, y = (r() ** 2) * 64
      ctx.globalAlpha = (1 - y / 65) * (0.1 + 0.37 * r())
      dot(x,y,r() * 46,0.35 + r() * 1.6,'#a9ffed',(r() - 0.5) * 0.09)
    }
    ctx.restore()
    for (let i = 0; i < 24; i++) {
      const x = 298 + r() * 365, y = 92 + r() * 76 + (x - 410) * 0.1
      ctx.save()
      ctx.translate(x,y)
      const s = r() * 0.75 + 0.3
      ctx.scale(s,s)
      shape('M-7 0 Q-1 -6 8 -1 Q1 5 -7 1 L-11 4 L-10 0 L-11 -4Z','#055b782c')
      ctx.restore()
    }

    function ridge(base, rise, color) {
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(0,600)
      for (let x = -25; x < 940; x += 13) {
        const y = base - rise * Math.pow(Math.abs(x - 468) / 468, 2) +
          Math.sin(x / 54) * 21 + Math.cos(x / 27) * 9 - r() * 20
        ctx.lineTo(x,y)
      }
      ctx.lineTo(915,600)
      ctx.fill()
    }
    ridge(417,173,'#13588666')
    ridge(461,167,'#10507b8f')

    function leaf(x,y,h,w,bend,base,tip) {
      ctx.save()
      ctx.translate(x,y)
      ctx.fillStyle = grad(0,-h,base,tip)
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.bezierCurveTo(-w + bend * 0.4,-h * 0.4, -w - bend * 0.5, -h * 0.8, bend,-h)
      ctx.bezierCurveTo(w - bend * 0.4,-h * 0.8, w + bend * 0.4, -h * 0.4, 0,0)
      ctx.fill()
      ctx.beginPath()
      ctx.moveTo(0,0)
      ctx.bezierCurveTo(bend * 0.3,-h * 0.4,-bend * 0.5,-h * 0.8,bend,-h)
      ctx.strokeStyle = '#c6ffe333'
      ctx.lineWidth = w / 11
      ctx.stroke()
      ctx.restore()
    }
    function kelp(x,y,h,light,shadow) {
      for (let i = 0; i < 12; i++) {
        const size = h * (r() * 0.66 + 0.35)
        ctx.save()
        ctx.translate(x + (r()-0.5)*64,y)
        ctx.rotate((r() - 0.49) * 1.05)
        leaf(0,0,size,4 + size / 15,(r() - 0.5) * size / 1.8,shadow,light)
        ctx.restore()
      }
    }
    for (const x of [0,65,137,228,682,779,865,917]) {
      kelp(x,465,95 + Math.abs(x - 450) * 0.38,'#1676949b','#07557e')
    }
    ridge(499,144,'#073f62')
    shape('M-20 411 C200 467 353 501 501 471 Q732 426 920 484 L920 610 L-20 610Z',
      grad(451,595,'#529da6','#91beb1','#c3cdb3'))
    shape('M-20 490 Q175 407 460 515 Q642 564 910 454 L910 601 L-20 601Z',
      grad(442,601,'#0b6181a3','#4cb3b391','#ebdab0'))
    for (let i = 0; i < 570; i++) {
      const x = r() * 900, y = 476 + r() * 140, s = r() ** 3 * 3 + 0.2
      dot(x,y,s,s / 2,r() > 0.4 ? '#fff4c256' : '#0f5f7544')
    }
    function rock(x,y,w,h,base,top) {
      ctx.save()
      ctx.translate(x,y)
      ctx.scale(w/100,h/100)
      shape('M-100 0 Q-98 -42 -64 -65 Q-53 -93 -13 -97 Q38 -109 65 -66 Q86 -59 100 0 Q-2 24 -100 0Z',
        grad(-96,-5,top,base))
      shape('M-95 -23 Q-63 -52 -51 -44 L-8 -79 L45 -87 L12 -67 L-23 -20 Q-45 -13 -95 -23Z','#66bfaf36')
      shape('M-47 -74 Q-25 -105 26 -97 L70 -66 L-11 -81Z','#8ee3cc42')
      shape('M3 -30 L25 -68 L75 -63 L43 -51 L32 -15Z','#041c363d')
      for (let i=0;i<45;i++) {
        dot(r()*117-61,-r()*69-6,r()*4,1+r()*4,r()>0.5?'#1a304638':'#99f6cb28')
      }
      ctx.restore()
    }
    function coral(x, y, size, base, tip, branches = 5) {
      ctx.save()
      ctx.translate(x, y)
      ctx.lineCap = 'round'
      ctx.strokeStyle = grad(0,-size*2.6,base,tip)
      function branch(x0, y0, angle, len, depth) {
        const x1 = x0 + Math.sin(angle) * len, y1 = y0 - Math.cos(angle) * len
        ctx.lineWidth = 1.1 + len * 0.24
        ctx.beginPath()
        ctx.moveTo(x0,y0)
        ctx.quadraticCurveTo(x1, y0 - len * 0.31, x1, y1)
        ctx.stroke()
        if (depth > 0) {
          branch(x1,y1,angle * 0.63 - r() * 0.83, len * (0.62 + r() * 0.19), depth-1)
          branch(x1,y1,angle * 0.64 + r() * 0.98, len * (0.55 + r() * 0.23), depth-1)
        } else {
          dot(x1,y1,1.8,2.6,tip)
        }
      }
      for (let j = -1; j <= 1; j++) branch(0,0,j * 0.85,size,branches)
      ctx.restore()
    }
    function discs(x,y,n,light,shade) {
      for (let i = 0; i < n; i++) {
        const w = 16 + r() * 26, xx = x + (r() - 0.5) * 85
        const yy = y - i * 4.4, angle = (r() - 0.5) * 0.65
        dot(xx, yy + 4, w, w / 3,shade,angle)
        dot(xx, yy, w, w / 3.6,light,angle)
        dot(xx, yy - 1, w * 0.89, w / 4.2,shade + '77',angle)
      }
    }
    kelp(28, 475, 234,'#34b4ae','#063854')
    kelp(817, 500, 179,'#53bc9e','#0d4656')
    kelp(889, 429, 250,'#1c9399','#033458')
    rock(906,488,167,145,'#062038','#126877')
    rock(25,488,186,125,'#052845','#24767e')
    coral(134,460,43,'#a9425d','#ff9974')
    coral(782,471,39,'#863d6c','#fd8e91')
    discs(849,452,8,'#71dabd','#147c85')
    discs(62,470,7,'#e1b16c','#b4624f')
    rock(175,510,91,57,'#0d3853','#26747b')
    rock(745,511,82,63,'#0c3654','#205e69')
    for (let i=0; i<38; i++) {
      const x = r() * 900, y = 506 + r() * 94, s = 2 + 19 * r()**2
      dot(x,y+3,s*1.5,s*0.36,'#154b5666')
      rock(x,y,s,s * 0.6,'#285f6a','#7db8a8')
    }
    kelp(47,537,154,'#54c192','#024656')
    kelp(853,539,138,'#239b84','#012c43')
    discs(729,524,6,'#f9b477','#a24e52')
    coral(205,516,23,'#c25951','#ffc38a',4)
    for (const x of [52,875]) {
      rock(x,596,171,109,'#03182d','#0c5763')
      kelp(x + (x < 400 ? 93 : -130),599,98,'#2d9890','#03253e')
      kelp(x,620,123,'#148679','#041d35')
    }
    const shade = ctx.createRadialGradient(450,255,170,450,255,520)
    ctx.fillStyle = stops(shade,['#001d3400','#03153304','#00192f61'])
    ctx.fillRect(0,0,900,600)
    ctx.fillStyle = grad(430,600,'#00243800','#00172e79')
    ctx.fillRect(0,430,900,170)
    ctx.restore()
  }
  window.TankReef = paint
})()
