'use strict'

const PEEK_WIDTH = 16
const PEEK_HEIGHT = 64

function getDockTarget(bounds, display) {
  const area = display?.workArea ?? display?.bounds
  if (!area || area.width < PEEK_WIDTH || area.height < 1) throw new Error('无法确定便签所在的屏幕')

  const side = bounds.x + bounds.width / 2 < area.x + area.width / 2 ? 'left' : 'right'
  const height = Math.min(bounds.height, area.height, PEEK_HEIGHT)
  const centeredY = Math.round(bounds.y + (bounds.height - height) / 2)
  return {
    side,
    bounds: {
      x: side === 'left' ? area.x : area.x + area.width - PEEK_WIDTH,
      y: Math.max(area.y, Math.min(centeredY, area.y + area.height - height)),
      width: PEEK_WIDTH,
      height,
    },
  }
}

function getSlideFrame(from, to) {
  const x = Math.min(from.x, to.x)
  const y = Math.min(from.y, to.y)
  return {
    x, y,
    width: Math.max(from.x + from.width, to.x + to.width) - x,
    height: Math.max(from.y + from.height, to.y + to.height) - y,
  }
}

module.exports = { getDockTarget, getSlideFrame }
