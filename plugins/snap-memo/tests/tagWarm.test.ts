import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 暖态窗口是有模块级状态的单例（timer + 挂起标记），
 * 每个用例 resetModules + 动态 import 拿一份干净模块，fake timers 驱动时间。
 */
async function loadTagWarm() {
  vi.resetModules()
  return await import('../src/core/tagWarm')
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('tagWarm 暖态窗口', () => {
  it('删除点燃 5s 窗口：到点自动熄灭', async () => {
    const { markTagWarm, isTagWarm } = await loadTagWarm()
    expect(isTagWarm()).toBe(false)
    markTagWarm()
    expect(isTagWarm()).toBe(true)
    vi.advanceTimersByTime(4999)
    expect(isTagWarm()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isTagWarm()).toBe(false)
  })

  it('窗口内移入挂起：重新计满 5s 并冻结，移出后从满 5s 恢复', async () => {
    const { markTagWarm, pauseTagWarm, resumeTagWarm, isTagWarm } = await loadTagWarm()
    markTagWarm()
    vi.advanceTimersByTime(4000) // 原窗口只剩 1s
    pauseTagWarm()
    vi.advanceTimersByTime(60000) // 指针停在标签上：窗口冻结
    expect(isTagWarm()).toBe(true)
    resumeTagWarm()
    vi.advanceTimersByTime(4999) // 恢复是重新计满 5s，不是只剩 1s
    expect(isTagWarm()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isTagWarm()).toBe(false)
  })

  it('非暖态时移入/移出是无害空操作，不影响后续窗口', async () => {
    const { pauseTagWarm, resumeTagWarm, markTagWarm, isTagWarm } = await loadTagWarm()
    pauseTagWarm()
    resumeTagWarm()
    expect(isTagWarm()).toBe(false)
    markTagWarm()
    vi.advanceTimersByTime(3000)
    resumeTagWarm() // 未挂起时的移出：不打断计时
    vi.advanceTimersByTime(1999)
    expect(isTagWarm()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isTagWarm()).toBe(false)
  })

  it('重复移入不叠加刷新：挂起只在第一次生效', async () => {
    const { markTagWarm, pauseTagWarm, resumeTagWarm, isTagWarm } = await loadTagWarm()
    markTagWarm()
    vi.advanceTimersByTime(2000)
    pauseTagWarm()
    vi.advanceTimersByTime(5000) // 挂起中再次移入（同一 chip 二次 enter）
    pauseTagWarm()
    vi.advanceTimersByTime(5000)
    resumeTagWarm()
    vi.advanceTimersByTime(4999) // 只挂起过一次，恢复后满 5s
    expect(isTagWarm()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isTagWarm()).toBe(false)
  })

  it('挂起期间再删除标签：解除挂起并重新满窗计时', async () => {
    const { markTagWarm, pauseTagWarm, isTagWarm } = await loadTagWarm()
    markTagWarm()
    vi.advanceTimersByTime(1000)
    pauseTagWarm()
    vi.advanceTimersByTime(30000)
    markTagWarm() // 接着删下一个标签：窗口刷新
    vi.advanceTimersByTime(5000)
    expect(isTagWarm()).toBe(false)
    markTagWarm()
    expect(isTagWarm()).toBe(true)
  })
})
