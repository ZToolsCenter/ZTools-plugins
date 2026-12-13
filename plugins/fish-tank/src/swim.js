(() => {
  'use strict'
  const starts = [[0.24,0.34,1], [0.69,0.33,-1], [0.47,0.56,-1],
    [0.76,0.62,-1], [0.22,0.63,1], [0.48,0.24,1]]
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
  const tau = Math.PI * 2

  function create(canvas, state, onMeal) {
    const ctx = canvas.getContext('2d', { alpha: false })
    const background = document.createElement('canvas')
    let width, height, scale, unit, t = 0, frame, active = false, last = 0
    let bodies = [], particles = [], target = null
    const bubbles = Array.from({length: 99}, (_, i) => ({
      x: Math.random(), y: Math.random(), phase: Math.random() * tau,
      speed: 0.012 + Math.random() * 0.05, size: Math.random() * (i < 30 ? 4.5 : 1.5) + 0.4
    }))
    function dimensions() {
      const oldW = width || 1, oldH = height || 1
      width = Math.max(1, canvas.clientWidth)
      height = Math.max(1, canvas.clientHeight)
      scale = Math.min(2, window.devicePixelRatio || 1)
      unit = Math.min(width / 800, height / 540)
      // A single CSS pixel can still round down to zero when zoomed out.
      canvas.width = background.width = Math.max(1, Math.round(width * scale))
      canvas.height = background.height = Math.max(1, Math.round(height * scale))
      ctx.setTransform(scale,0,0,scale,0,0)
      window.TankReef(background.getContext('2d'), background.width, background.height)
      for (const b of [...bodies, ...particles]) {
        b.x *= width / oldW
        b.y *= height / oldH
      }
      sync()
    }
    function sync() {
      bodies = state.fish.map((f, i) => {
        const old = bodies.find(b => b.f === f)
        const size = clamp(58 + f.cm * 1.45, 72, 127) * unit
        if (old) return { ...old, size }
        const [x, y, side] = starts[i] || [0.45 + Math.random() * 0.12, 0.42, i % 2 ? -1 : 1]
        return { f, x: x * width, y: y * height, side, size, tilt: 0,
          phase: f.seed % 83, speed: 10 + f.seed % 14, heading: side, lane: y }
      })
      draw()
    }
    function feed() {
      if (!active || state.paused || particles.length) return false
      const x = width * (0.32 + 0.36 * Math.random())
      particles = Array.from({ length: 8 }, () => ({
        x: x + (Math.random() - 0.5) * width * 0.22,
        y: -Math.random() * 38, dy: 40 + 12 * Math.random(), time: t
      }))
      return true
    }
    function move(dt) {
      t += dt
      for (const p of particles) {
        p.y += p.dy * dt * unit
        p.x += Math.sin(t * 3.5 + p.dy) * dt * 9
      }
      particles = particles.filter(p => t - p.time < 8 && p.y < 0.87 * height)
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i], border = b.size * 0.58
        let food = null, near = Infinity
        for (const p of particles) {
          const d = Math.hypot(p.x - b.x, p.y - b.y)
          if (d < near) { food = p; near = d }
        }
        const chase = food && food.y > 0.12 * height && near < width * 0.63
        const normalY = (b.lane + Math.sin(t * 0.43 + b.phase) * 0.047) * height
        let dx = b.side * b.speed * (1 + 0.27 * Math.sin(b.phase + t)) * unit
        let dy = (normalY - b.y) * 0.75
        if (chase) {
          dx = (food.x - b.x) * 1.5
          dy = (food.y - b.y) * 1.55
          if (Math.abs(dx) > 8) b.side = Math.sign(dx)
          if (near < b.size * 0.42) {
            particles.splice(particles.indexOf(food),1)
            onMeal(i)
          }
        } else {
          if (b.x < border * 1.35) b.side = 1
          if (b.x > width - border * 1.35) b.side = -1
          for (const other of bodies) {
            if (other === b) continue
            const d = Math.abs(b.y - other.y)
            if (Math.abs(b.x - other.x) < (b.size + other.size) * 0.45 && d < b.size * 0.55) {
              dy += (b.y > other.y ? 1 : -1) * (b.size * 0.55 - d) * 0.85
            }
          }
        }
        const cap = 135 * unit, speed = Math.max(1, Math.hypot(dx,dy) / cap)
        b.x = clamp(b.x + dt * dx / speed,border,width - border)
        b.y = clamp(b.y + dt * dy / speed,0.16 * height,0.76 * height)
        b.heading += (b.side - b.heading) * Math.min(1, dt * 4.8)
        const angle = clamp(dy / (60 * unit), -0.43, 0.43) * b.side
        b.tilt += (angle - b.tilt) * Math.min(1, dt * 3)
      }
    }
    function draw() {
      ctx.drawImage(background,0,0,width,height)
      for (const bubble of bubbles) {
        const x = bubble.x * width + Math.sin(t * 0.73 + bubble.phase) * 9
        const y = (1 - (bubble.y + t * bubble.speed) % 1) * height
        const rad = bubble.size * unit
        ctx.beginPath()
        ctx.arc(x,y,rad,0,tau)
        if (bubble.size < 2) {
          ctx.fillStyle = '#d6ffed65'
          ctx.fill()
        } else {
          ctx.strokeStyle = '#cdffff6e'
          ctx.lineWidth = 0.9 * unit
          ctx.stroke()
          ctx.beginPath()
          ctx.arc(x,y,rad * 0.62,3.7,5.1)
          ctx.strokeStyle = '#f1ffffc2'
          ctx.stroke()
        }
      }
      for (const p of particles) {
        ctx.fillStyle = '#ffd07d'
        ctx.strokeStyle = '#964125'
        ctx.beginPath()
        ctx.arc(p.x,p.y,3.4 * unit,0,tau)
        ctx.fill()
        ctx.stroke()
      }
      for (const b of bodies) {
        const heading = b.heading === 0 ? 0.18 : Math.sign(b.heading) * Math.max(0.18, Math.abs(b.heading))
        window.TankPortrait(ctx,b.f,b.x,b.y,b.size,heading,b.phase + 4 * t,b.tilt)
      }
      if (target && bodies.includes(target)) {
        ctx.save()
        ctx.strokeStyle = '#e8fffc9e'
        ctx.beginPath()
        ctx.arc(target.x,target.y,target.size * 0.64,0,tau)
        ctx.stroke()
        ctx.restore()
      }
    }
    function tick(now) {
      if (now - last >= 1000 / 32) {
        move(Math.min(0.08, (now - last) / 1000))
        last = now
        draw()
      }
      frame = requestAnimationFrame(tick)
    }
    function setActive(next) {
      active = next
      cancelAnimationFrame(frame)
      last = performance.now()
      if (next && !state.paused) frame = requestAnimationFrame(tick)
      else draw()
    }
    function find(event) {
      const {left,top} = canvas.getBoundingClientRect()
      const x = event.clientX - left, y = event.clientY - top
      return bodies.findLastIndex(b => Math.hypot((b.x-x)/b.size,(b.y-y)*1.3/b.size) < 0.54)
    }
    function hover(i) {
      if (target === bodies[i]) return
      target = bodies[i]
      canvas.style.cursor = target ? 'pointer' : ''
      if (state.paused) draw()
    }
    dimensions()
    new ResizeObserver(dimensions).observe(canvas)
    return { feed, sync, setActive, find, hover }
  }
  window.TankSwim = create
})()
