import { afterEach, describe, expect, it, vi } from 'vitest'
import { ASSIGNABLE_KEYS, KEYBOARD_LAYOUT, keyFace } from '../src/core/keyboardLayout'
import { DEFAULT_SETTINGS } from '../src/core/types'
import {
  activateEditorQuickKey,
  bindEditorQuickKeys,
  clearQuickKeys,
  paintQuickKeys,
  quickKeyTarget,
  scheduleQuickKeysPaint
} from '../src/core/quickKeyBadges'
import {
  QUICK_KEY_LIMIT,
  QUICK_KEY_ORDER,
  enabledQuickKeys,
  moveQuickKey,
  toggleQuickKey,
  hasConflictingPrimaryModifier,
  isQuickModifierHeld,
  isQuickModifierKey,
  quickKeyEventIndex,
  quickKeyIndex,
  quickKeySequence,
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
    expect([0, 1, 8].map((index) => quickKeyLabel(index))).toEqual(['1', '2', '9'])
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

  it('默认禁用数字 0，功能键和非数字小键盘键不匹配', () => {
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

describe('keyboard layout', () => {
  it('包含 104 个实体按键，字母、数字、修饰键的物理 code 正确', () => {
    expect(KEYBOARD_LAYOUT).toHaveLength(104)
    expect(KEYBOARD_LAYOUT.find((cap) => cap.label === 'F1')?.code).toBe('F1')
    expect(KEYBOARD_LAYOUT.filter((cap) => cap.key === '1')).toHaveLength(2)
    expect(KEYBOARD_LAYOUT.find((cap) => cap.code === 'KeyQ')?.key).toBe('q')
    expect(KEYBOARD_LAYOUT.find((cap) => cap.code === 'ShiftLeft')?.modifier).toBe(true)
    expect(new Set(KEYBOARD_LAYOUT.map((cap) => cap.code)).size).toBe(104)
    const modifiers = KEYBOARD_LAYOUT.filter((cap) => cap.modifier)
    expect(modifiers).toHaveLength(8)
    expect(modifiers.every((cap) => !cap.key)).toBe(true)
    const assignable = KEYBOARD_LAYOUT.filter((cap) => cap.key)
    expect(assignable).toHaveLength(96)
    expect(ASSIGNABLE_KEYS.size).toBe(86)
    expect(new Set([...ASSIGNABLE_KEYS].map(keyFace)).size).toBe(86)
    for (const cap of assignable) {
      const keys = [...ASSIGNABLE_KEYS]
      expect(quickKeyIndex({ code: cap.code, key: cap.label }, keys)).toBe(keys.indexOf(cap.key!))
    }
  })

  it('按四分之一键宽检查错位排布及双行数字键，没有重叠或越界', () => {
    const occupied = new Set<string>()
    for (const cap of KEYBOARD_LAYOUT) {
      expect(cap.x + cap.width).toBeLessThanOrEqual(23)
      expect(cap.row + cap.height).toBeLessThanOrEqual(6)
      for (let row = cap.row; row < cap.row + cap.height; row++) {
        for (let x = cap.x; x < cap.x + cap.width; x += 0.25) {
          const cell = `${row}-${x}`
          expect(occupied.has(cell), cap.code).toBe(false)
          occupied.add(cell)
        }
      }
    }
  })
})

describe('自定义序号', () => {
  it('新增键放到末尾，移出再加入不重复，修饰键不写入', () => {
    const first = toggleQuickKey(DEFAULT_SETTINGS, 'F1')
    const next = toggleQuickKey(first, '0')
    expect(enabledQuickKeys(next)).toEqual([...enabledQuickKeys(DEFAULT_SETTINGS), 'F1', '0'])
    expect(next.disabledQuickKeys).toEqual([])
    expect(toggleQuickKey(next, 'AltLeft')).toBe(next)
    expect(enabledQuickKeys(toggleQuickKey(next, 'F1'))).toEqual([...enabledQuickKeys(DEFAULT_SETTINGS), '0'])
    expect(toggleQuickKey(next, '0').disabledQuickKeys).toEqual(['0'])
    expect(enabledQuickKeys(toggleQuickKey(toggleQuickKey(first, 'a'), 'a')).slice(-1)).toEqual(['a'])
  })

  it('双向跨行、相邻及原地移动，禁用键不参与排序', () => {
    const settings = toggleQuickKey(DEFAULT_SETTINGS, 'F2')
    const order = moveQuickKey(settings, 'F2', '1')
    expect(order).toEqual(['F2', ...enabledQuickKeys(DEFAULT_SETTINGS), '0'])
    expect(moveQuickKey({ ...settings, quickKeyOrder: order }, 'F2', 'z')).toEqual(settings.quickKeyOrder)
    expect(moveQuickKey(settings, '1', '2').slice(0, 3)).toEqual(['2', '1', '3'])
    expect(moveQuickKey(settings, '1', '0')).toBe(settings.quickKeyOrder)
    expect(moveQuickKey(settings, '1', '1')).toBe(settings.quickKeyOrder)
    expect(quickKeySequence(['0'], 'alt', 'list', false, order)[0]).toBe('F2')
    expect(quickKeySequence(['0'], 'alt', 'editor', false, order)[0]).toBe('F2')
  })

  it('两页按各自保留的快捷键过滤，保留其他键的相对顺序', () => {
    const order = ['F10', 'ArrowDown', 'Equal', 'Enter', 'Comma', 'F2']
    expect(quickKeySequence([], 'shift', 'list', false, order)).toEqual(['ArrowDown', 'Comma', 'F2'])
    expect(quickKeySequence([], 'alt', 'list', false, order)).toEqual(['F10', 'Enter', 'Comma', 'F2'])
    expect(quickKeySequence([], 'ctrl', 'editor', false, order)).toEqual(['F10', 'ArrowDown', 'Equal', 'Comma', 'F2'])
  })
})

describe('quickKeySequence', () => {
  it('默认屏蔽 0 保持旧版的 1~9、a~z 编号', () => {
    const sequence = quickKeySequence(['0'], 'alt', 'list', false)
    expect(sequence).toEqual([...'123456789abcdefghijklmnopqrstuvwxyz'])
    expect(sequence.length).toBe(35)
  })

  it('旧配置启用 0 时保留在 9 后面，禁用键移除后其余字符顺延', () => {
    expect(quickKeySequence([], 'alt', 'list', false).slice(0, 11)).toEqual([...'1234567890a'])
    expect(quickKeySequence(['2', 'b'], 'alt', 'list', false).slice(0, 10)).toEqual([...'134567890a'])
  })

  it('两页跳过平台和编辑器已使用的组合，保留剩余字母', () => {
    for (const modifier of ['ctrl', 'meta'] as const) {
      const editor = quickKeySequence([], modifier, 'editor', modifier === 'meta')
      expect(editor.join('')).not.toMatch(/[acvxzybiueks]/)
      expect(editor).toEqual(expect.arrayContaining(['q', 'j']))
      const list = quickKeySequence([], modifier, 'list', modifier === 'meta')
      expect(list.join('')).not.toMatch(/[nedfzacvx]/)
      expect(list).toContain('q')
    }
  })
})

describe('首页与编辑页的键帽', () => {
  afterEach(() => {
    clearQuickKeys()
    vi.unstubAllGlobals()
  })

  it('首页重绘后按新键位取片段，键位用尽、全部禁用时清理旧目标', () => {
    const items = Array.from({ length: 36 }, (_, i) => ({
      dataset: { copyText: `片段${i}` },
      getAttribute: () => 'text',
      getBoundingClientRect: () => ({ left: 12, top: i * 10, width: 40, height: 10 })
    }))
    const badges = new Set<{ textContent: string }>()
    const layer = { setAttribute: vi.fn(), appendChild: badges.add.bind(badges) }
    vi.stubGlobal('document', {
      body: { appendChild: vi.fn() },
      querySelector: (selector: string) => selector === '.memo-track' ? { querySelectorAll: () => items } : null,
      createElement: (tag: string) => {
        if (tag === 'div') return layer
        const badge = { textContent: '', style: {}, remove: () => badges.delete(badge) }
        return badge
      }
    })
    let draw: FrameRequestCallback | undefined
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      draw = callback
      return 1
    })
    expect(paintQuickKeys(QUICK_KEY_ORDER)).toBe(36)
    expect(quickKeyTarget(35)?.payload).toBe('片段35')
    scheduleQuickKeysPaint('123')
    scheduleQuickKeysPaint('0b')
    draw?.(0)
    expect([...badges].map((badge) => badge.textContent)).toEqual(['0', 'b'])
    const index = quickKeyEventIndex({ ...modState({ altKey: true }), code: 'KeyB', key: 'b' }, 'alt', '0b')
    expect(quickKeyTarget(index)?.payload).toBe('片段1')
    expect(quickKeyTarget(2)).toBeNull()
    const custom = quickKeySequence(['0'], 'alt', 'list', false, ['1', 'F2', 'Semicolon', '0'])
    expect(paintQuickKeys(custom)).toBe(3)
    expect([...badges].map((badge) => badge.textContent)).toEqual(['1', 'F2', ';'])
    const second = quickKeyEventIndex({ ...modState({ altKey: true }), code: 'F2', key: 'F2' }, 'alt', custom)
    expect(quickKeyTarget(second)?.payload).toBe('片段1')
    expect(paintQuickKeys([])).toBe(0)
    expect(badges.size).toBe(0)
    expect(quickKeyTarget(0)).toBeNull()
  })

  it('方向键和反斜杠按显示键面命中工具，长按不重复触发', () => {
    const keys = ['ArrowRight', 'Backslash']
    const buttons = keys.map(() => ({ dataset: {} as DOMStringMap, click: vi.fn() }))
    const bar = { querySelectorAll: () => buttons }
    vi.stubGlobal('document', bar)
    const clean = bindEditorQuickKeys(bar as unknown as HTMLElement, null, keys)
    expect(buttons.map((button) => button.dataset.quickKey)).toEqual(['→', '\\'])
    for (const [index, code] of keys.entries()) {
      for (const repeat of [false, true]) {
        const event = { ...modState({ altKey: true }), code, key: keyFace(code), repeat } as KeyboardEvent
        expect(activateEditorQuickKey(event, 'alt', keys)).toBe(true)
      }
      expect(buttons[index].click).toHaveBeenCalledTimes(1)
    }
    clean()
  })

  it('连续按 Alt+1、Alt+2 选择标题，菜单未命中时不触发工具，关闭后恢复原编号', () => {
    const keys = '123'
    const tools = Array.from({ length: 3 }, () => ({ dataset: {} as DOMStringMap, click: vi.fn() }))
    const options = Array.from({ length: 2 }, () => ({ dataset: {} as DOMStringMap, click: vi.fn() }))
    const bar = { querySelectorAll: () => tools } as unknown as HTMLElement
    const panel = { querySelectorAll: () => options } as unknown as HTMLElement
    vi.stubGlobal('document', {
      querySelectorAll: (selector: string) => selector.includes('.rich-pop') ? options : tools
    })
    const open = { ...modState({ altKey: true }), code: 'Digit1', key: '1' } as KeyboardEvent
    const select = { ...open, code: 'Digit2', key: '2' } as KeyboardEvent
    const clearBar = bindEditorQuickKeys(bar, null, keys)
    expect(activateEditorQuickKey(open, 'alt', keys)).toBe(true)
    expect(tools[0].click).toHaveBeenCalledOnce()
    clearBar()
    const clearPanel = bindEditorQuickKeys(bar, null, keys, panel)
    expect(tools.every((button) => !button.dataset.quickKey)).toBe(true)
    expect(options.map((button) => button.dataset.quickKey)).toEqual(['1', '2'])
    expect(activateEditorQuickKey({ ...open, repeat: true } as KeyboardEvent, 'alt', keys, 'popover')).toBe(true)
    expect(options[0].click).not.toHaveBeenCalled()
    const unused = { ...open, code: 'Digit3', key: '3' } as KeyboardEvent
    expect(activateEditorQuickKey(unused, 'alt', keys, 'popover')).toBe(false)
    expect(activateEditorQuickKey(select, 'alt', keys, 'popover')).toBe(true)
    expect(options[1].click).toHaveBeenCalledOnce()
    expect(tools[1].click).not.toHaveBeenCalled()
    clearPanel()
    const restore = bindEditorQuickKeys(bar, null, keys)
    expect(options.every((button) => !button.dataset.quickKey)).toBe(true)
    expect(activateEditorQuickKey(select, 'alt', keys)).toBe(true)
    expect(tools[1].click).toHaveBeenCalledOnce()
    restore()
  })

  it('弹层切换后按自定义顺序重新编号，键位不足或全部关闭时不保留旧键帽', () => {
    const bar = { querySelectorAll: () => [] } as unknown as HTMLElement
    const options = Array.from({ length: 7 }, () => ({ dataset: {} as DOMStringMap }))
    const panel = { querySelectorAll: () => options } as unknown as HTMLElement
    const clear = bindEditorQuickKeys(bar, null, ['F2', '7', 'ArrowRight'], panel)
    expect(options.map((item) => item.dataset.quickKey)).toEqual(['F2', '7', '→', undefined, undefined, undefined, undefined])
    clear()
    const unbind = bindEditorQuickKeys(bar, null, [], panel)
    expect(options.every((item) => !item.dataset.quickKey)).toBe(true)
    unbind()
  })

  it('表格工具条接续主工具栏编号，切换后不保留已禁用的键', () => {
    const buttons = Array.from({ length: 4 }, () => ({ dataset: {} as DOMStringMap }))
    const bar = { querySelectorAll: () => buttons.slice(0, 2) } as unknown as HTMLElement
    const table = { querySelectorAll: () => buttons.slice(2) } as unknown as HTMLElement
    const unbind = bindEditorQuickKeys(bar, table, '20ab')
    expect(buttons.map((button) => button.dataset.quickKey)).toEqual(['2', '0', 'a', 'b'])
    unbind()
    const clean = bindEditorQuickKeys(bar, table, 'a')
    expect(buttons.map((button) => button.dataset.quickKey)).toEqual(['a', undefined, undefined, undefined])
    clean()
  })
})

describe('quickKeyEventIndex', () => {
  it('仅命中已分配给序号的数字或字母，并返回序号位置', () => {
    const sequence = '12ab'
    expect(
      quickKeyEventIndex({ ...modState({ altKey: true }), code: 'Digit2', key: '2' }, 'alt', sequence)
    ).toBe(1)
    expect(
      quickKeyEventIndex({ ...modState({ altKey: true }), code: 'KeyB', key: '∫' }, 'alt', sequence)
    ).toBe(3)
    expect(
      quickKeyEventIndex({ ...modState({ altKey: true }), code: 'KeyZ', key: 'z' }, 'alt', sequence)
    ).toBe(-1)
  })

  it('要求单一指定修饰键，额外修饰键和未按键均不命中', () => {
    expect(quickKeyEventIndex({ ...modState(), code: 'Digit1', key: '1' }, 'alt', QUICK_KEY_ORDER)).toBe(-1)
    expect(
      quickKeyEventIndex(
        { ...modState({ altKey: true, ctrlKey: true }), code: 'Digit1', key: '1' },
        'alt',
        QUICK_KEY_ORDER
      )
    ).toBe(-1)
    expect(
      quickKeyEventIndex(
        { ...modState({ altKey: true, shiftKey: true }), code: 'Digit1', key: '1' },
        'alt',
        QUICK_KEY_ORDER
      )
    ).toBe(-1)
    expect(
      quickKeyEventIndex(
        { ...modState({ ctrlKey: true, shiftKey: true }), code: 'Digit1', key: '1' },
        'ctrl',
        QUICK_KEY_ORDER
      )
    ).toBe(-1)
  })

  it('四种修饰键在两页的物理按键、实际分配顺序和键帽一一对应', () => {
    for (const modifier of ['alt', 'shift', 'ctrl', 'meta'] as const) {
      const pressed = modState({ [`${modifier}Key`]: true })
      for (const page of ['list', 'editor'] as const) {
        const keys = quickKeySequence(['2', 'b'], modifier, page, modifier === 'meta')
        expect(keys.join('')).toMatch(/^134567890[a-z]+$/)
        for (const cap of KEYBOARD_LAYOUT) {
          const event = { ...pressed, code: cap.code, key: cap.label }
          const index = quickKeyEventIndex(event, modifier, keys)
          expect(index).toBe(cap.key ? keys.indexOf(cap.key) : -1)
          if (index >= 0) expect(quickKeyLabel(index, keys)).toBe(cap.key)
        }
      }
    }
  })

  it('启用 0 后支持两个数字区及第 36 个键，关闭 Num Lock 时保留导航', () => {
    const keys = quickKeySequence([], 'alt', 'list', false)
    for (const code of ['Digit0', 'Numpad0']) {
      expect(quickKeyIndex({ code, key: '0' }, keys)).toBe(9)
    }
    expect(quickKeyIndex({ code: 'Numpad0', key: 'Insert' }, keys)).toBe(-1)
    expect(quickKeyIndex({ code: 'Numpad4', key: 'ArrowLeft' }, keys)).toBe(-1)
    expect(quickKeyLabel(35, keys)).toBe('z')
  })

  it('用户关闭所有序号后不分配键帽，也不会通过事件兜底触发', () => {
    const empty = quickKeySequence([...QUICK_KEY_ORDER], 'alt', 'editor', false)
    expect(empty).toEqual([])
    expect(quickKeyLabel(0, empty)).toBeNull()
    expect(quickKeyEventIndex({ ...modState({ altKey: true }), key: 'A' }, 'alt', empty)).toBe(-1)
  })
})
