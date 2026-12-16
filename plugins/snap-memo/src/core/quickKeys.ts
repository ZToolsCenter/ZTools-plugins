/** 数字与字母沿用旧字符，其他序号按物理键名分配，避免 F1 被拆成两个键。 */
import { DEFAULT_SETTINGS, QUICK_KEY_ORDER, type QuickKeyModifier, type Settings } from './types'
import { ASSIGNABLE_KEYS, KEY_BY_CODE, keyFace } from './keyboardLayout'

export { QUICK_KEY_ORDER }
export type QuickKeys = string | readonly string[]
type KeySettings = Pick<Settings, 'disabledQuickKeys' | 'quickKeyOrder'>

/** 设置页显示完整参与顺序，暂被某个页面占用的组合也保留在原位。 */
export function enabledQuickKeys(settings: KeySettings): string[] {
  return settings.quickKeyOrder.filter((key) => !settings.disabledQuickKeys.includes(key))
}

/** 只在用户指定的顺序中增加或移除一个键。旧版禁用名单仍只记录字母和数字。 */
export function toggleQuickKey(settings: KeySettings, key: string): KeySettings {
  if (!ASSIGNABLE_KEYS.has(key)) return settings
  const active = enabledQuickKeys(settings)
  const next = active.includes(key) ? active.filter((item) => item !== key) : [...active, key]
  const disabledQuickKeys = [...QUICK_KEY_ORDER].filter((item) => !next.includes(item))
  return { quickKeyOrder: [...next, ...disabledQuickKeys], disabledQuickKeys }
}

/** 将参与键移动到目标的原索引，支持首尾、跨行和相邻移动，保持其余键的相对顺序。 */
export function moveQuickKey(settings: KeySettings, source: string, target: string): string[] {
  const order = enabledQuickKeys(settings)
  const from = order.indexOf(source)
  const to = order.indexOf(target)
  if (from < 0 || to < 0 || from === to) return settings.quickKeyOrder
  order.splice(from, 1)
  order.splice(to, 0, source)
  return [...order, ...settings.disabledQuickKeys]
}

/** 按页面过滤有明确用途的组合，切换修饰键不改动已保存的顺序。 */
export function quickKeySequence(
  disabled: readonly string[],
  modifier: QuickKeyModifier,
  page: 'list' | 'editor',
  isMac: boolean,
  order: readonly string[] = DEFAULT_SETTINGS.quickKeyOrder
): string[] {
  const reserved = new Set(disabled)
  if (page === 'list') {
    for (const key of ['Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract']) reserved.add(key)
    if (modifier === 'alt') {
      reserved.add('ArrowUp')
      reserved.add('ArrowDown')
    }
    if (modifier === 'shift') {
      for (const key of ['F10', 'Tab', 'Enter', 'NumpadEnter']) reserved.add(key)
    }
    if (modifier === (isMac ? 'meta' : 'ctrl')) {
      for (const key of [...'nedfzacvx', 'Comma', 'Slash']) reserved.add(key)
    }
  } else if (modifier === 'ctrl' || modifier === 'meta') {
    for (const key of [...'acvxzybiueks', 'Enter', 'NumpadEnter']) reserved.add(key)
  }
  return order.filter((key) => !reserved.has(key))
}

/** 默认沿用旧版序号，用户自定义后的上限由各页序号串的长度决定。 */
const DEFAULT_KEYS = quickKeySequence(DEFAULT_SETTINGS.disabledQuickKeys, 'alt', 'list', false)
export const QUICK_KEY_LIMIT = DEFAULT_KEYS.length

/** 取阅读顺序对应的键面文字，未分配或序号池已耗尽时不显示键帽。 */
export function quickKeyLabel(index: number, keys: QuickKeys = DEFAULT_KEYS): string | null {
  const key = keys[index]
  return key ? keyFace(key) : null
}

/** 按物理键反查完整标识。无 code 时按字符兜底，Num Lock 关闭时保留数字区导航。 */
export function quickKeyIndex(e: { code?: string; key: string }, keys: QuickKeys = DEFAULT_KEYS): number {
  const code = e.code
  if (!code || code === 'Unidentified')
    return /^[a-z0-9]$/i.test(e.key) ? keys.indexOf(e.key.toLowerCase()) : -1
  if (code.startsWith('Numpad') && /^(?:Arrow|Home|End|Page|Insert|Clear|Delete)/.test(e.key)) return -1
  const key = KEY_BY_CODE.get(code)?.key
  return key ? keys.indexOf(key) : -1
}

/** 仅单个指定修饰键加序号键触发，避免占用 Ctrl+Shift+S 等组合及 AltGr 输入。 */
export function quickKeyEventIndex(
  event: ModifierState & { code?: string; key: string },
  modifier: QuickKeyModifier,
  keys: QuickKeys
): number {
  if (!isQuickModifierHeld(event, modifier)) return -1
  if (hasConflictingPrimaryModifier(event, modifier)) return -1
  if ((modifier !== 'shift' && event.shiftKey) || (modifier !== 'alt' && event.altKey)) return -1
  return quickKeyIndex(event, keys)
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
 * 这里只检查指定键是否按住，序号触发时再由 quickKeyEventIndex 排除额外修饰键。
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
export function isQuickModifierKey(e: { key: string; code?: string }, modifier: QuickKeyModifier): boolean {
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
        key === 'meta' || key === 'os' || key === 'win' || e.code === 'MetaLeft' || e.code === 'MetaRight'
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
