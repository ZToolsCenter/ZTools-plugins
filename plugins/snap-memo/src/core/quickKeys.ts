/**
 * 序号快贴的键位表与修饰键判定：序号 0~8 → 1~9，9~34 → a~z（合计 35 条）。
 * 键帽展示（列表）与键盘解析（全局键盘路由）共用这一张表，
 * 保证「看到的编号」与「按下的键」永远一致；修饰键由设置切换，
 * 键盘按下/抬起、鼠标点击与提示文案都从同一处读取。
 */
import type { QuickKeyModifier } from './types'

/** 可快捷粘贴的条目上限（1~9 共 9 个 + a~z 共 26 个）。 */
export const QUICK_KEY_LIMIT = 35

/** 序号 → 键帽字符（0~8 → '1'~'9'，9~34 → 'a'~'z'）；越界返回 null（不显示键帽）。 */
export function quickKeyLabel(index: number): string | null {
  if (!Number.isInteger(index) || index < 0 || index >= QUICK_KEY_LIMIT) return null
  if (index < 9) return String(index + 1)
  return String.fromCharCode(97 + index - 9)
}

/**
 * 键盘事件 → 序号；不匹配返回 -1。
 * 优先读 e.code（物理键位）：macOS 的 Option+字母会产出 å/ø 等特殊字符，
 * 非美式布局下 e.key 也会漂移，只有 code 稳定；code 缺失时才退回 e.key 的字符判断。
 */
export function quickKeyIndex(e: { code?: string; key: string }): number {
  const code = e.code ?? ''
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(code)
  if (digit) return Number(digit[1]) - 1
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter) return 9 + (letter[1]!.charCodeAt(0) - 65)
  // 其余 Numpad 键（运算符/Enter 等）不参与
  if (code.startsWith('Numpad')) return -1
  // 兜底：无 code（合成事件 / 部分输入法）时按字符判断
  if (/^[1-9]$/.test(e.key)) return Number(e.key) - 1
  if (/^[a-zA-Z]$/.test(e.key)) return 9 + (e.key.toUpperCase().charCodeAt(0) - 65)
  return -1
}

/** 键盘/鼠标事件共有的修饰键状态字段（组件点击回调与全局键盘路由共用）。 */
export interface ModifierState {
  altKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

/**
 * 设置的快贴修饰键当前是否按住；键盘与鼠标事件都走这里。
 * 只认设置指定的那一个修饰键（Alt+Shift+序号 仍算 Alt 命中）；
 * 合成事件省略的修饰键字段按「未按下」处理。
 */
export function isQuickModifierHeld(e: ModifierState, modifier: QuickKeyModifier): boolean {
  switch (modifier) {
    case 'alt':
      return Boolean(e.altKey)
    case 'ctrl':
      return Boolean(e.ctrlKey)
    case 'shift':
      return Boolean(e.shiftKey)
    case 'meta':
      return Boolean(e.metaKey)
  }
}

/**
 * 该按键事件是否命中快贴修饰键自身的按下/抬起（用于显隐键帽与松手粘贴）。
 * 读 code 兜底非美式布局；meta 在部分浏览器里 key 报 'OS'/'Win'。
 */
export function isQuickModifierKey(
  e: { key: string; code?: string },
  modifier: QuickKeyModifier
): boolean {
  const key = e.key.toLowerCase()
  switch (modifier) {
    case 'alt':
      return key === 'alt' || e.code === 'AltLeft' || e.code === 'AltRight'
    case 'ctrl':
      return key === 'control' || e.code === 'ControlLeft' || e.code === 'ControlRight'
    case 'shift':
      return key === 'shift' || e.code === 'ShiftLeft' || e.code === 'ShiftRight'
    case 'meta':
      return (
        key === 'meta' ||
        key === 'os' ||
        key === 'win' ||
        e.code === 'MetaLeft' ||
        e.code === 'MetaRight'
      )
  }
}

/**
 * 是否同时按住了另一个「主修饰键」（Ctrl / ⌘）：这类组合留给宿主与系统快捷键，
 * 不触发序号快贴（保持旧版 Ctrl+Alt+序号 不误粘贴的行为）。
 */
export function hasConflictingPrimaryModifier(e: ModifierState, modifier: QuickKeyModifier): boolean {
  // Boolean 兜底：合成事件/测试桩可能省略部分修饰键字段，返回值始终是布尔
  return Boolean((modifier !== 'ctrl' && e.ctrlKey) || (modifier !== 'meta' && e.metaKey))
}

/** 设置项、提示栏与帮助浮层显示的键名：macOS 用符号，其余平台用键名。 */
export function quickModifierKeyLabel(modifier: QuickKeyModifier, isMac: boolean): string {
  if (isMac) {
    switch (modifier) {
      case 'alt':
        return '⌥'
      case 'ctrl':
        return '⌃'
      case 'shift':
        return '⇧'
      case 'meta':
        return '⌘'
    }
  }
  switch (modifier) {
    case 'alt':
      return 'Alt'
    case 'ctrl':
      return 'Ctrl'
    case 'shift':
      return 'Shift'
    case 'meta':
      return 'Win'
  }
}
