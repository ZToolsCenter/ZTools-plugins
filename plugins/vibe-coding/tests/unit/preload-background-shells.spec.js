import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { MAX_OUTPUT_CHARS, createBackgroundShells } = require('../../src-ztools/preload/runtime/tools/background-shells.js')

const posixOnly = { skip: process.platform === 'win32' ? '后台进程用例使用 POSIX Shell 命令' : false }

/**
 * 轮询条件直到满足或超时。
 * @param {() => boolean} predicate 判断条件。
 * @param {number} timeoutMs 最长等待毫秒数。
 * @returns {Promise<void>} 条件满足后结束的 Promise。
 * @throws {Error} 超时仍未满足时抛出。
 */
async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待后台进程状态超时')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

/**
 * 判断进程是否仍然存在。
 * @param {number} pid 进程号。
 * @returns {boolean} 进程是否存在。
 */
function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * 创建使用当前进程环境的后台进程表与临时工作目录。
 * @returns {{shells: ReturnType<typeof createBackgroundShells>, cwd: string}} 测试夹具。
 */
function createFixture() {
  return {
    shells: createBackgroundShells({ getEnvironment: () => ({ ...process.env }) }),
    cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'zvc-background-')),
  }
}

test('后台 Shell 立即返回标识并可按偏移读取输出', posixOnly, async () => {
  const { shells, cwd } = createFixture()
  try {
    const started = shells.start({ command: "printf 'hello-bg\\n'; pwd; sleep 30", background: true }, cwd)
    assert.match(started.shell_id, /^[0-9a-f-]{36}$/)
    assert.equal(typeof started.pid, 'number')

    await waitFor(() => shells.readOutput({ shell_id: started.shell_id }).output.includes(fs.realpathSync(cwd)))
    const output = shells.readOutput({ shell_id: started.shell_id })
    assert.equal(output.active, true)
    assert.equal(output.code, null)
    assert.ok(output.output.startsWith('hello-bg\n'))
    assert.equal(shells.readOutput({ shell_id: started.shell_id, offset: 6 }).output.startsWith('bg\n'), true)

    const [summary] = shells.list()
    assert.equal(summary.id, started.shell_id)
    assert.equal(summary.active, true)
    assert.equal(summary.pid, started.pid)
    assert.equal(summary.outputChars, output.totalChars)
    assert.equal('child' in summary, false)
    assert.equal('output' in summary, false)
  } finally {
    shells.cleanup()
  }
})

test('终止后台 Shell 会结束进程组并保留退出状态', posixOnly, async () => {
  const { shells, cwd } = createFixture()
  const { shell_id: id, pid } = shells.start({ command: 'sleep 30' }, cwd)
  await waitFor(() => isAlive(pid))

  assert.deepEqual(shells.kill({ shell_id: id }), { ok: true })
  assert.equal(shells.readOutput({ shell_id: id }).active, false)
  await waitFor(() => !isAlive(pid))
  // 重复终止已结束的进程保持幂等。
  assert.deepEqual(shells.kill({ shell_id: id }), { ok: true })
})

test('后台输出只保留最近的有界窗口', posixOnly, async () => {
  const { shells, cwd } = createFixture()
  try {
    const { shell_id: id } = shells.start({ command: 'yes a | head -n 70000' }, cwd)
    await waitFor(() => shells.readOutput({ shell_id: id }).active === false)
    const result = shells.readOutput({ shell_id: id })
    assert.equal(result.code, 0)
    assert.equal(result.totalChars, MAX_OUTPUT_CHARS)
  } finally {
    shells.cleanup()
  }
})

test('退出清理终止全部活动后台进程并清空进程表', posixOnly, async () => {
  const { shells, cwd } = createFixture()
  const first = shells.start({ command: 'sleep 30' }, cwd)
  const second = shells.start({ command: 'sleep 30' }, cwd)
  await waitFor(() => isAlive(first.pid) && isAlive(second.pid))

  shells.cleanup()

  assert.deepEqual(shells.list(), [])
  await waitFor(() => !isAlive(first.pid) && !isAlive(second.pid))
})

test('读取或终止不存在的后台进程返回明确错误', () => {
  const { shells } = createFixture()

  assert.throws(() => shells.readOutput({ shell_id: 'missing' }), { message: '后台进程不存在' })
  assert.throws(() => shells.kill({ shell_id: 'missing' }), { message: '后台进程不存在' })
  assert.throws(() => shells.readOutput(), { message: '后台进程不存在' })
})
