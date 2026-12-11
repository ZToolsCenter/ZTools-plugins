import { describe, expect, it } from 'vitest'
import {
  QUICK_KEY_LIMIT,
  hasConflictingPrimaryModifier,
  isQuickModifierHeld,
  isQuickModifierKey,
  quickKeyIndex,
  quickKeyLabel,
  quickModifierKeyLabel,
  type ModifierState
} from '../src/core/quickKeys'

/** 测试桩：只声明按下的修饰键，其余按未按下补齐。 */
function modState(pressed: Partial<ModifierState> = {}): ModifierState {
  return { altKey: false, ctrlKey: false, shiftKey: false, metaKey: false, ...pressed }
}

describe('quickKeyLabel', () => {
  it('0~8 映射到 1~9', () => {
    expect([0, 1, 8].map(quickKeyLabel)).toEqual(['1', '2', '9'])
  })

  it('9~34 映射到 a~z（小写，与按下的键一致）', () => {
    expect(quickKeyLabel(9)).toBe('a')
    expect(quickKeyLabel(10)).toBe('b')
    expect(quickKeyLabel(34)).toBe('z')
  })

  it('越界或非整数返回 null（不显示键帽）', () => {
    expect(quickKeyLabel(-1)).toBeNull()
    expect(quickKeyLabel(QUICK_KEY_LIMIT)).toBeNull()
    expect(quickKeyLabel(1.5)).toBeNull()
  })
})

describe('quickKeyIndex', () => {
  it('数字键 1~9 → 0~8（读 code）', () => {
    expect(quickKeyIndex({ code: 'Digit1', key: '1' })).toBe(0)
    expect(quickKeyIndex({ code: 'Digit9', key: '9' })).toBe(8)
  })

  it('字母键 a~z → 9~34', () => {
    expect(quickKeyIndex({ code: 'KeyA', key: 'a' })).toBe(9)
    expect(quickKeyIndex({ code: 'KeyZ', key: 'z' })).toBe(34)
  })

  it('macOS Option+字母：e.key 变成特殊字符时仍按物理键位命中', () => {
    expect(quickKeyIndex({ code: 'KeyA', key: 'å' })).toBe(9)
  })

  it('无 code 时按字符兜底（大写字母同样命中）', () => {
    expect(quickKeyIndex({ key: '3' })).toBe(2)
    expect(quickKeyIndex({ key: 'B' })).toBe(10)
  })

  it('小键盘 Numpad1~9 与主键区数字等价（序号快贴同样命中）', () => {
    for (let n = 1; n <= 9; n++) {
      expect(quickKeyIndex({ code: `Numpad${n}`, key: String(n) })).toBe(n - 1)
    }
    expect(quickKeyIndex({ code: 'Numpad5', key: '5' })).toBe(quickKeyIndex({ code: 'Digit5', key: '5' }))
  })

  it('数字 0、功能键、非数字小键盘键不匹配', () => {
    expect(quickKeyIndex({ code: 'Digit0', key: '0' })).toBe(-1)
    expect(quickKeyIndex({ code: 'Numpad0', key: '0' })).toBe(-1)
    expect(quickKeyIndex({ code: 'Escape', key: 'Escape' })).toBe(-1)
    expect(quickKeyIndex({ code: 'NumpadAdd', key: '+' })).toBe(-1)
    expect(quickKeyIndex({ code: 'NumpadEnter', key: 'Enter' })).toBe(-1)
    expect(quickKeyIndex({ code: 'AltLeft', key: 'Alt' })).toBe(-1)
  })

  it('键帽与解析互为逆映射（1~9 + a~z 全覆盖）', () => {
    for (let i = 0; i < QUICK_KEY_LIMIT; i++) {
      const label = quickKeyLabel(i)
      expect(label).not.toBeNull()
      const code = /^\d$/.test(label!) ? `Digit${label}` : `Key${label!.toUpperCase()}`
      expect(quickKeyIndex({ code, key: label! })).toBe(i)
    }
  })
})

describe('isQuickModifierHeld', () => {
  const pressed = { altKey: true, ctrlKey: true, shiftKey: true, metaKey: true }
  const none = { altKey: false, ctrlKey: false, shiftKey: false, metaKey: false }

  it('按设置只认对应的修饰键（附加其他修饰键不影响命中）', () => {
    expect(isQuickModifierHeld(pressed, 'alt')).toBe(true)
    expect(isQuickModifierHeld(pressed, 'ctrl')).toBe(true)
    expect(isQuickModifierHeld(pressed, 'shift')).toBe(true)
    expect(isQuickModifierHeld(pressed, 'meta')).toBe(true)
    for (const m of ['alt', 'ctrl', 'shift', 'meta'] as const) {
      expect(isQuickModifierHeld(none, m)).toBe(false)
    }
  })

  it('不会把相邻修饰键误判为命中', () => {
    expect(isQuickModifierHeld({ ...none, altKey: true }, 'ctrl')).toBe(false)
    expect(isQuickModifierHeld({ ...none, metaKey: true }, 'alt')).toBe(false)
  })
})

describe('isQuickModifierKey', () => {
  it('识别修饰键自身的按下/抬起（key 与物理 code 都认）', () => {
    expect(isQuickModifierKey({ key: 'Alt', code: 'AltLeft' }, 'alt')).toBe(true)
    expect(isQuickModifierKey({ key: 'Control', code: 'ControlRight' }, 'ctrl')).toBe(true)
    expect(isQuickModifierKey({ key: 'Shift', code: 'ShiftLeft' }, 'shift')).toBe(true)
    expect(isQuickModifierKey({ key: 'Meta', code: 'MetaRight' }, 'meta')).toBe(true)
    // 部分浏览器把 Win 键报告为 OS / Win
    expect(isQuickModifierKey({ key: 'OS' }, 'meta')).toBe(true)
    expect(isQuickModifierKey({ key: 'Win' }, 'meta')).toBe(true)
  })

  it('普通序号键不算修饰键，且不会跨修饰键误命中', () => {
    expect(isQuickModifierKey({ key: '1', code: 'Digit1' }, 'alt')).toBe(false)
    expect(isQuickModifierKey({ key: 'Alt', code: 'AltLeft' }, 'ctrl')).toBe(false)
  })
})

describe('hasConflictingPrimaryModifier', () => {
  it('Ctrl/⌘ 与所选修饰键并存时视为冲突（留给宿主快捷键）', () => {
    expect(hasConflictingPrimaryModifier(modState({ altKey: true, metaKey: true }), 'alt')).toBe(true)
    expect(hasConflictingPrimaryModifier(modState({ altKey: true, ctrlKey: true }), 'alt')).toBe(true)
    expect(hasConflictingPrimaryModifier(modState({ ctrlKey: true, metaKey: true }), 'ctrl')).toBe(true)
  })

  it('Shift 与主修饰键并存不算冲突，选中的主修饰键自身也不算冲突', () => {
    expect(hasConflictingPrimaryModifier(modState({ altKey: true, shiftKey: true }), 'alt')).toBe(false)
    expect(hasConflictingPrimaryModifier(modState({ ctrlKey: true, altKey: true }), 'ctrl')).toBe(false)
    expect(hasConflictingPrimaryModifier(modState({ metaKey: true, shiftKey: true }), 'meta')).toBe(false)
  })
})

describe('quickModifierKeyLabel', () => {
  it('Windows 显示键名，macOS 显示符号', () => {
    const modifiers = ['alt', 'ctrl', 'shift', 'meta'] as const
    expect(modifiers.map((m) => quickModifierKeyLabel(m, false))).toEqual(['Alt', 'Ctrl', 'Shift', 'Win'])
    expect(modifiers.map((m) => quickModifierKeyLabel(m, true))).toEqual(['⌥', '⌃', '⇧', '⌘'])
  })
})
