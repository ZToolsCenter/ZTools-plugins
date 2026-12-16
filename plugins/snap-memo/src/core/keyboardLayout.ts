/** ANSI 104 键布局。坐标和宽度以标准键宽为单位，视觉间距由组件统一留出。 */
export interface Keycap {
  code: string
  label: string
  x: number
  row: number
  width: number
  height: number
  /** 数字与字母沿用旧字符，其他键使用物理 code。左右修饰键只做按下反馈。 */
  key?: string
  modifier?: boolean
}

type KeySpec = string | [code: string, label: string, width?: number, height?: number]

/** 横排一组键。两区数字共用序号，其余非修饰键按物理 code 独立配置。 */
function row(y: number, start: number, ...specs: KeySpec[]): Keycap[] {
  let x = start
  return specs.map((spec) => {
    const [code, label, width = 1, height = 1] =
      typeof spec === 'string' ? ([`${/^\d$/.test(spec) ? 'Digit' : 'Key'}${spec}`, spec] as const) : spec
    const modifier = /^(Alt|Control|Meta|Shift)(Left|Right)$/.test(code)
    const key = /^[A-Z0-9]$/.test(label) ? label.toLowerCase() : code
    const cap = { code, label, x, row: y, width, height, key: modifier ? undefined : key, modifier }
    x += width
    return cap
  })
}

/** 功能行、主键区、导航区和数字区共用 23 个标准键宽，保留分组间隙、错行及双行键。 */
export const KEYBOARD_LAYOUT: readonly Keycap[] = [
  ...row(0, 0, ['Escape', 'Esc']),
  ...row(0, 2, ['F1', 'F1'], ['F2', 'F2'], ['F3', 'F3'], ['F4', 'F4']),
  ...row(0, 6.5, ['F5', 'F5'], ['F6', 'F6'], ['F7', 'F7'], ['F8', 'F8']),
  ...row(0, 11, ['F9', 'F9'], ['F10', 'F10'], ['F11', 'F11'], ['F12', 'F12']),
  ...row(0, 15.5, ['PrintScreen', 'Prt'], ['ScrollLock', 'Scr'], ['Pause', 'Pau']),

  ...row(1, 0, ['Backquote', '`'], ...'1234567890', ['Minus', '-'], ['Equal', '='], ['Backspace', '⌫', 2]),
  ...row(
    2,
    0,
    ['Tab', 'Tab', 1.5],
    ...'QWERTYUIOP',
    ['BracketLeft', '['],
    ['BracketRight', ']'],
    ['Backslash', '\\', 1.5]
  ),
  ...row(
    3,
    0,
    ['CapsLock', 'Caps', 1.75],
    ...'ASDFGHJKL',
    ['Semicolon', ';'],
    ['Quote', "'"],
    ['Enter', 'Enter', 2.25]
  ),
  ...row(
    4,
    0,
    ['ShiftLeft', 'Shift', 2.25],
    ...'ZXCVBNM',
    ['Comma', ','],
    ['Period', '.'],
    ['Slash', '/'],
    ['ShiftRight', 'Shift', 2.75]
  ),
  ...row(
    5,
    0,
    ['ControlLeft', 'Ctrl', 1.25],
    ['MetaLeft', 'Win', 1.25],
    ['AltLeft', 'Alt', 1.25],
    ['Space', 'Space', 6.25],
    ['AltRight', 'Alt', 1.25],
    ['MetaRight', 'Win', 1.25],
    ['ContextMenu', '☰', 1.25],
    ['ControlRight', 'Ctrl', 1.25]
  ),

  ...row(1, 15.5, ['Insert', 'Ins'], ['Home', 'Hm'], ['PageUp', 'Pg↑']),
  ...row(2, 15.5, ['Delete', 'Del'], ['End', 'End'], ['PageDown', 'Pg↓']),
  ...row(4, 16.5, ['ArrowUp', '↑']),
  ...row(5, 15.5, ['ArrowLeft', '←'], ['ArrowDown', '↓'], ['ArrowRight', '→']),

  ...row(1, 19, ['NumLock', 'Num'], ['NumpadDivide', '/'], ['NumpadMultiply', '*'], ['NumpadSubtract', '-']),
  ...row(2, 19, ['Numpad7', '7'], ['Numpad8', '8'], ['Numpad9', '9'], ['NumpadAdd', '+', 1, 2]),
  ...row(3, 19, ['Numpad4', '4'], ['Numpad5', '5'], ['Numpad6', '6']),
  ...row(4, 19, ['Numpad1', '1'], ['Numpad2', '2'], ['Numpad3', '3'], ['NumpadEnter', '↵', 1, 2]),
  ...row(5, 19, ['Numpad0', '0', 2], ['NumpadDecimal', '.'])
]

/** 物理事件和设置导入都只接受键盘上存在的键。 */
export const KEY_BY_CODE = new Map(KEYBOARD_LAYOUT.map((cap) => [cap.code, cap]))
export const ASSIGNABLE_KEYS = new Set(KEYBOARD_LAYOUT.flatMap((cap) => (cap.key ? [cap.key] : [])))

/** 主键区和数字区有同形符号，序号键帽用 Num 前缀区分。 */
export function keyFace(key: string): string {
  const cap = KEY_BY_CODE.get(key)
  if (!cap) return key
  return key.startsWith('Numpad') ? `Num${cap.label}` : cap.label
}
