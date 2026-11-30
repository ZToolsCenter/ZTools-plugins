import assert from 'node:assert/strict'
import test from 'node:test'
import { createPersistenceQueue } from '../../src/engine/persistence-queue.js'
import { createConversationHistoryRuntime } from '../../src/services/conversation-history-runtime.js'
import { deferred, waitFor } from './support/engine-harness.js'

/**
 * 创建一个只含持久化所需字段的会话运行时。
 * @returns {Record<string, any>} 会话运行时。
 */
function createRuntime() {
  return {
    id: 'c1',
    messages: [],
    historyTotal: 0,
    modelKey: 'model-a',
    reasoningEffort: '',
    projectId: '',
    workspaceLocked: false,
    enabledToolNames: [],
    enabledSkills: [],
    autoApproveTools: true,
    tasks: [],
    pendingMessages: [],
    contextState: {},
    contextMeter: {},
    hasImages: false,
  }
}

test('同一会话的保存严格串行，写入期间产生的修改由下一次保存提交', async () => {
  const history = createConversationHistoryRuntime({ bridge: null, markRaw: (value) => value })
  const runtime = createRuntime()
  const events = []
  const firstWrite = deferred()
  const bridge = {
    commitConversationChanges: async (id, changes) => {
      const label = changes.upserts.map((message) => message.content).join(',')
      events.push(`start:${label}`)
      if (events.length === 1) await firstWrite.promise
      events.push(`end:${label}`)
      return { id, updatedAt: events.length }
    },
  }
  const saved = []
  const queue = createPersistenceQueue({ bridge, history, trace: () => {}, onSaved: (conversation) => saved.push(conversation) })
  const message = history.appendMessage(runtime, { id: 'm1', role: 'assistant', content: 'v1' })

  const first = queue.persist(runtime)
  await waitFor(() => events.length === 1, 'first write started')
  message.content = 'v2'
  history.markMessageDirty(runtime, message)
  const second = queue.persist(runtime)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(events, ['start:v1'])
  assert.deepEqual([...queue.pendingIds()], ['c1'])

  firstWrite.resolve()
  await Promise.all([first, second])

  assert.deepEqual(events, ['start:v1', 'end:v1', 'start:v2', 'end:v2'])
  assert.equal(saved.length, 2)
  assert.deepEqual(history.captureChanges(runtime), [])
  assert.deepEqual([...queue.pendingIds()], [])
})

test('写入期间的新修改在没有后续保存时继续保持待提交', async () => {
  const history = createConversationHistoryRuntime({ bridge: null, markRaw: (value) => value })
  const runtime = createRuntime()
  const write = deferred()
  const queue = createPersistenceQueue({
    bridge: { commitConversationChanges: () => write.promise },
    history,
    trace: () => {},
  })
  const message = history.appendMessage(runtime, { id: 'm1', role: 'assistant', content: 'v1' })

  const pending = queue.persist(runtime)
  await new Promise((resolve) => setImmediate(resolve))
  message.content = 'v2'
  history.markMessageDirty(runtime, message)
  write.resolve(null)
  await pending

  assert.deepEqual(history.captureChanges(runtime).map((entry) => entry.message.content), ['v2'])
})

test('前一次保存失败不会阻塞后续保存', async () => {
  const history = createConversationHistoryRuntime({ bridge: null, markRaw: (value) => value })
  const runtime = createRuntime()
  let calls = 0
  const queue = createPersistenceQueue({
    bridge: {
      commitConversationChanges: async () => {
        calls += 1
        if (calls === 1) throw new Error('disk full')
        return null
      },
    },
    history,
    trace: () => {},
  })
  history.appendMessage(runtime, { id: 'm1', role: 'user', content: 'hi' })

  await assert.rejects(queue.persist(runtime), /disk full/)
  await queue.persist(runtime)

  assert.equal(calls, 2)
  assert.deepEqual(history.captureChanges(runtime), [])
})
