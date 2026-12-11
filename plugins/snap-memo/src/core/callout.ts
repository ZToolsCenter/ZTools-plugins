/**
 * 锚定气泡（callout）的贴视口定位（纯函数）。
 *
 * 场景：列表里搜索命中图片的识别文字时，浮框贴着图片侧边弹出，并带一支指向图片的小箭头——
 * 识别文字不再占用列表正文，只在浮框里出现。
 * 选边顺序：右侧放得下 → 右侧；否则左侧放得下 → 左侧；否则下方 → 上方（窄窗口兜底）。
 * 结果 left/top 直接写进浮框的 fixed 内联样式；arrow 是箭头沿浮框「贴着图片那条边」的偏移量，
 * 让箭头始终指着图片中线（被视口边距夹住时除外）。
 */

/** 锚点（图片）的视口坐标（getBoundingClientRect 的子集）。 */
export interface CalloutAnchor {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

/** 浮框相对锚点的方位：right/left 为侧边弹出，below/above 为上下弹出。 */
export type CalloutSide = 'right' | 'left' | 'below' | 'above'

export interface CalloutPlacement {
  left: number
  top: number
  side: CalloutSide
  /** 箭头中心：right/left 时是距浮框顶边的偏移（top），below/above 时是距浮框左边的偏移（left）。 */
  arrow: number
}

/** 浮框与锚点的间距（px）：留出箭头与一点呼吸空间。 */
export const CALLOUT_GAP = 10
/** 浮框距视口边缘的安全边距（px）。 */
export const CALLOUT_MARGIN = 8
/** 箭头中心距浮框圆角的最小距离（px）：太靠边箭头会压在圆角上。 */
const ARROW_INSET = 16

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

/**
 * 计算浮框的 fixed 坐标。
 * @param anchor 锚点（图片）的视口矩形
 * @param width 浮框实测宽度
 * @param height 浮框实测高度
 * @param viewportWidth 视口宽度（window.innerWidth）
 * @param viewportHeight 视口高度（window.innerHeight）
 */
export function computeCalloutPlacement(
  anchor: CalloutAnchor,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number
): CalloutPlacement {
  const maxLeft = Math.max(CALLOUT_MARGIN, viewportWidth - width - CALLOUT_MARGIN)
  const maxTop = Math.max(CALLOUT_MARGIN, viewportHeight - height - CALLOUT_MARGIN)
  const centerX = anchor.left + anchor.width / 2
  const centerY = anchor.top + anchor.height / 2
  // 浮框极窄/极矮时箭头没有滑动空间：内缩量退化为一半，箭头恒在正中
  const vInset = Math.min(ARROW_INSET, Math.max(2, height / 2))
  const hInset = Math.min(ARROW_INSET, Math.max(2, width / 2))

  // 右侧：浮框左边缘贴图片右边缘；垂直方向以图片中线对齐，再夹进视口
  if (anchor.right + CALLOUT_GAP + width <= viewportWidth - CALLOUT_MARGIN) {
    const top = clamp(centerY - height / 2, CALLOUT_MARGIN, maxTop)
    return {
      left: anchor.right + CALLOUT_GAP,
      top,
      side: 'right',
      arrow: clamp(centerY - top, vInset, height - vInset)
    }
  }
  // 左侧：浮框右边缘贴图片左边缘（窗口右侧放不下时）
  if (anchor.left - CALLOUT_GAP - width >= CALLOUT_MARGIN) {
    const top = clamp(centerY - height / 2, CALLOUT_MARGIN, maxTop)
    return {
      left: anchor.left - CALLOUT_GAP - width,
      top,
      side: 'left',
      arrow: clamp(centerY - top, vInset, height - vInset)
    }
  }
  // 上下弹出：横向以图片中线对齐（窄窗口 / 图片顶满整行时）
  const left = clamp(centerX - width / 2, CALLOUT_MARGIN, maxLeft)
  if (anchor.bottom + CALLOUT_GAP + height <= viewportHeight - CALLOUT_MARGIN) {
    return {
      left,
      top: anchor.bottom + CALLOUT_GAP,
      side: 'below',
      arrow: clamp(centerX - left, hInset, width - hInset)
    }
  }
  const top = clamp(anchor.top - CALLOUT_GAP - height, CALLOUT_MARGIN, maxTop)
  return {
    left,
    top,
    side: 'above',
    arrow: clamp(centerX - left, hInset, width - hInset)
  }
}
