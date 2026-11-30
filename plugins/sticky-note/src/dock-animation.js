export const dockTiming = {
  duration: 260,
  easing: 'cubic-bezier(.333, 1, .667, 1)',
  fill: 'both',
}

function getKeyframe(bounds, frame, note, side, docked) {
  // Clamp against the current viewport so the first and last poses also fit the native window
  // before it grows to the animation frame and after it shrinks to its final bounds.
  const left = `clamp(0px, ${bounds.x - frame.x}px, 100vw - ${bounds.width}px)`
  const top = `clamp(0px, ${bounds.y - frame.y}px, 100vh - ${bounds.height}px)`
  const right = `calc(100vw - ${bounds.width}px - ${left})`
  const bottom = `calc(100vh - ${bounds.height}px - ${top})`
  const radius = docked ? (side === 'left' ? '0px 4px 4px 0px' : '4px 0px 0px 4px') : '10px'
  const x = side === 'left' ? `calc(${left} + ${bounds.width - note.width}px)` : left
  const y = `calc(${top} + ${(bounds.height - note.height) / 2}px)`
  return {
    clipPath: `inset(${top} ${right} ${bottom} ${left} round ${radius})`,
    transform: `translate3d(${x}, ${y}, 0px)`,
  }
}

export function getDockKeyframes({ from, to, frame, side, restoring }) {
  const note = restoring ? to : from
  return {
    note,
    start: getKeyframe(from, frame, note, side, restoring),
    end: getKeyframe(to, frame, note, side, !restoring),
  }
}

export function waitForViewport({ width, height }) {
  if (window.innerWidth === width && window.innerHeight === height) return Promise.resolve()
  return new Promise(resolve => {
    function finish() {
      window.removeEventListener('resize', check)
      clearTimeout(timeout)
      resolve()
    }
    function check() {
      if (window.innerWidth === width && window.innerHeight === height) finish()
    }
    const timeout = setTimeout(finish, 150)
    window.addEventListener('resize', check)
  })
}
