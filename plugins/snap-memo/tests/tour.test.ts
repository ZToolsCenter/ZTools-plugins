import { describe, expect, it } from 'vitest'
import {
  SUBINPUT_ANCHOR,
  TOUR_GAP,
  TOUR_MARGIN,
  TOUR_STEPS,
  computeTourPlacement,
  expandSpotlight,
  tourAnchorSelector,
  virtualAnchorRect
} from '../src/core/tour'

/** 统一场景：380×580 的插件窗口（与宿主窗口一致）。 */
const VW = 380
const VH = 580
const CARD_W = 360
const CARD_H = 200

/** 首条备忘：满宽、贴顶。 */
const anchor = { left: 12, top: 60, width: 356, height: 120 }

describe('TOUR_STEPS', () => {
  it('步骤 id 唯一，顺序从欢迎页开始', () => {
    const ids = TOUR_STEPS.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids[0]).toBe('welcome')
  })

  it('真实锚点的步骤都能给出选择器，无锚点步骤用于居中卡片', () => {
    for (const step of TOUR_STEPS) {
      if (!step.anchor) {
        expect(step.pad).toBe(0)
        // 序号快贴是「讲特性」而不是「指某个控件」：居中卡片 + 自带演示
        expect(step.id === 'quick' || step.id === 'mouse').toBe(true)
      } else if (step.anchor === 'subinput') {
        // 欢迎步指向宿主子输入框：视口外虚拟锚点，没有对应 DOM
        expect(tourAnchorSelector(step.anchor)).toBeNull()
        expect(virtualAnchorRect(step.anchor)).not.toBeNull()
      } else {
        expect(tourAnchorSelector(step.anchor)).toBe(`[data-tour="${step.anchor}"]`)
        expect(virtualAnchorRect(step.anchor)).toBeNull()
      }
    }
  })
})

describe('virtualAnchorRect', () => {
  it('子输入框示意矩形贴视口顶，水平中心距左 225px', () => {
    const rect = virtualAnchorRect('subinput')!
    expect(rect.top).toBe(SUBINPUT_ANCHOR.top)
    expect(rect.top).toBe(0)
    expect(rect.height).toBe(SUBINPUT_ANCHOR.height)
    expect(rect.left + rect.width / 2).toBeCloseTo(SUBINPUT_ANCHOR.centerX, 5)
  })
  it('示意条落在插件视口内：箭头正对子输入框中心', () => {
    const rect = virtualAnchorRect('subinput')!
    expect(rect.left).toBeGreaterThanOrEqual(0)
    expect(rect.left + rect.width).toBeLessThanOrEqual(VW)
    expect(rect.left + rect.width / 2).toBeCloseTo(SUBINPUT_ANCHOR.centerX, 5)
  })

  it('欢迎步只定位不挖洞：矩形贴视口顶，卡片定位在其下方、箭头向上', () => {
    const step = TOUR_STEPS[0]!
    // 组件对虚拟矩形同样走 expandSpotlight 外扩，但不落进高亮层（无洞）
    const rect = expandSpotlight(virtualAnchorRect(step.anchor!)!, step.pad, VW, VH)
    expect(rect.top).toBe(0)
    const p = computeTourPlacement(rect, CARD_W, CARD_H, VW, VH)
    expect(p.side).toBe('below')
    expect(p.top).toBe(rect.top + rect.height + TOUR_GAP)
    // 箭头指向子输入框中心线（夹进视口后落在卡片顶部边）
    expect(p.arrow).toBeGreaterThan(0)
    expect(p.arrow).toBeLessThan(CARD_W)
  })

  it('非虚拟锚点返回 null；subinput 之外没有其它虚拟锚点', () => {
    expect(virtualAnchorRect('item')).toBeNull()
    expect(virtualAnchorRect('hint')).toBeNull()
    expect(virtualAnchorRect('new')).toBeNull()
    expect(virtualAnchorRect('more')).toBeNull()
  })
})

describe('computeTourPlacement', () => {
  it('下方放得下时贴在锚点下方，横向以锚点中线对齐', () => {
    const p = computeTourPlacement(anchor, CARD_W, CARD_H, VW, VH)
    expect(p.side).toBe('below')
    expect(p.top).toBe(anchor.top + anchor.height + TOUR_GAP)
    // 锚点中线 190 → 卡片左边 10，被夹到安全边距 12
    expect(p.left).toBe(TOUR_MARGIN)
    // 箭头指向锚点中线（相对卡片左边 190 - 12）
    expect(p.arrow).toBe(190 - TOUR_MARGIN)
  })

  it('下方放不下时翻到上方，底边与锚点隔开一个间距', () => {
    const low = { left: 12, top: 420, width: 356, height: 120 }
    const p = computeTourPlacement(low, CARD_W, CARD_H, VW, VH)
    expect(p.side).toBe('above')
    expect(p.top).toBe(low.top - TOUR_GAP - CARD_H)
  })

  it('锚点靠右时卡片被夹回视口内，箭头跟着滑到锚点中线', () => {
    const right = { left: 300, top: 60, width: 60, height: 120 }
    const p = computeTourPlacement(right, CARD_W, CARD_H, VW, VH)
    // 380 - 360 - 12 = 8，比安全边距还小：卡片贴左边距，箭头指向锚点中线 330
    expect(p.left).toBe(TOUR_MARGIN)
    expect(p.arrow).toBe(330 - TOUR_MARGIN)
  })

  it('无锚点时居中', () => {
    const p = computeTourPlacement(null, CARD_W, CARD_H, VW, VH)
    expect(p.side).toBe('center')
    expect(p.left).toBe(TOUR_MARGIN)
    expect(p.top).toBe((VH - CARD_H) / 2)
    expect(p.arrow).toBe(0)
  })

  it('上下都放不下时选空间更大的一侧，并把卡片夹进视口', () => {
    // 锚点几乎占满视口：上下剩余空间都不够放整张卡片
    const tall = { left: 12, top: 100, width: 356, height: 400 }
    const p = computeTourPlacement(tall, CARD_W, CARD_H, VW, VH)
    expect(p.side).toBe('above')
    expect(p.top).toBe(TOUR_MARGIN)
  })

  it('窗口极窄时箭头仍落在卡片内（不会压到圆角外）', () => {
    const p = computeTourPlacement(anchor, 120, CARD_H, VW, VH)
    expect(p.arrow).toBeGreaterThanOrEqual(2)
    expect(p.arrow).toBeLessThanOrEqual(118)
  })
})

describe('expandSpotlight', () => {
  it('按内边距外扩', () => {
    const s = expandSpotlight({ left: 20, top: 30, width: 100, height: 50 }, 6, VW, VH)
    expect(s).toEqual({ left: 14, top: 24, width: 112, height: 62 })
  })

  it('贴视口边缘时不把高亮框画到窗口外', () => {
    const s = expandSpotlight({ left: 0, top: 0, width: VW, height: 40 }, 6, VW, VH)
    expect(s.left).toBe(0)
    expect(s.top).toBe(0)
    expect(s.width).toBe(VW)
    expect(s.height).toBe(46)
  })
})
