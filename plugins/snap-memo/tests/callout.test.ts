import { describe, expect, it } from 'vitest'
import { CALLOUT_GAP, CALLOUT_MARGIN, computeCalloutPlacement } from '../src/core/callout'

/** 统一场景：580 高的插件窗口（与宿主窗口一致），宽 380。 */
const VW = 380
const VH = 580

/** 折叠态缩略图：40px 高、96px 宽，贴在条目左内边距后。 */
const anchor = { left: 40, top: 100, right: 136, bottom: 140, width: 96, height: 40 }

describe('computeCalloutPlacement', () => {
  it('右侧放得下时贴图片右边缘弹出，垂直以图片中线对齐', () => {
    const p = computeCalloutPlacement(anchor, 200, 80, VW, VH)
    expect(p.side).toBe('right')
    expect(p.left).toBe(anchor.right + CALLOUT_GAP)
    // 图片中线 120，浮框高 80 → 顶边 80
    expect(p.top).toBe(80)
    // 箭头落在图片中线（相对浮框顶边 40）
    expect(p.arrow).toBe(40)
  })

  it('右侧放不下时翻到左侧，右边缘贴图片左边缘', () => {
    const right = { left: 250, top: 100, right: 346, bottom: 140, width: 96, height: 40 }
    const p = computeCalloutPlacement(right, 200, 80, VW, VH)
    expect(p.side).toBe('left')
    expect(p.left).toBe(right.left - CALLOUT_GAP - 200)
    expect(p.arrow).toBe(40)
  })

  it('两侧都放不下（窄窗口）时改为下方弹出，横向以图片中线对齐', () => {
    const p = computeCalloutPlacement(anchor, 300, 80, 360, VH)
    expect(p.side).toBe('below')
    expect(p.top).toBe(anchor.bottom + CALLOUT_GAP)
    // 图片中线 88 → 浮框左边 88 - 150 = -62，被夹到边距 8
    expect(p.left).toBe(CALLOUT_MARGIN)
    expect(p.arrow).toBe(88 - CALLOUT_MARGIN)
  })

  it('下方也放不下时改为上方弹出', () => {
    const low = { left: 40, top: 540, right: 136, bottom: 580, width: 96, height: 40 }
    const p = computeCalloutPlacement(low, 300, 100, 360, VH)
    expect(p.side).toBe('above')
    expect(p.top).toBe(low.top - CALLOUT_GAP - 100)
  })

  it('贴视口顶部时顶边被夹到安全边距，箭头跟着滑到图片中线', () => {
    const nearTop = { left: 40, top: 10, right: 136, bottom: 50, width: 96, height: 40 }
    const p = computeCalloutPlacement(nearTop, 200, 80, VW, VH)
    expect(p.top).toBe(CALLOUT_MARGIN)
    expect(p.arrow).toBe(30 - CALLOUT_MARGIN)
  })

  it('箭头偏移被夹在浮框内（不会跑到圆角外）', () => {
    // 浮框很矮：中线偏移超界，箭头夹到内缩量
    const p = computeCalloutPlacement(anchor, 200, 20, VW, VH)
    expect(p.arrow).toBeGreaterThanOrEqual(2)
    expect(p.arrow).toBeLessThanOrEqual(18)
  })

  it('边距常量为 10px 间距与 8px 视口边距', () => {
    expect(CALLOUT_GAP).toBe(10)
    expect(CALLOUT_MARGIN).toBe(8)
  })
})
