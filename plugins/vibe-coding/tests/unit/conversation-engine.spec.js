import assert from 'node:assert/strict'
import test from 'node:test'
import {
  callTools,
  createEngineHarness,
  deferred,
  fail,
  reply,
  requestRoles,
  waitFor,
} from './support/engine-harness.js'

const findCall = (runtime, id) => runtime.messages.flatMap((message) => message.tool_calls || []).find((call) => call.id === id)
const lastAssistant = (runtime) => runtime.messages.findLast((message) => message.role === 'assistant')

test('一轮对话：用户消息、助手回复、完成时间和标题依次落盘', async () => {
  const { engine, bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime()
  bridge.chatScript.push(reply('你好！'))

  await send(runtime, '你好')

  assert.deepEqual(runtime.messages.map((message) => message.role), ['user', 'assistant'])
  assert.equal(lastAssistant(runtime).content, '你好！')
  assert.equal(lastAssistant(runtime).status, 'completed')
  assert.ok(lastAssistant(runtime).completedAt > 0)
  assert.equal(runtime.busy, false)
  assert.equal(runtime.workspaceLocked, true)
  // 最后一次提交包含完整的用户与助手消息。
  const upserted = new Map(bridge.commits.flatMap((commit) => commit.changes.upserts).map((message) => [message.id, message]))
  assert.equal([...upserted.values()].find((message) => message.role === 'assistant').content, '你好！')
  assert.equal(engine.runtimes.get('c1'), runtime)
})

test('等待确认的工具：批准后执行，结果进入下一次模型请求', async () => {
  const { engine, bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime({ autoApproveTools: false })
  bridge.chatScript.push(callTools({ id: 'call-1', name: 'write', args: { path: 'a.txt', content: 'x' } }), reply('写好了'))
  bridge.toolHandlers.write = async () => 'ok'

  const turn = send(runtime, '写个文件')
  await waitFor(() => findCall(runtime, 'call-1')?.status === 'waiting', 'tool waiting')
  assert.equal(bridge.toolInvocations.length, 0)

  engine.approveTool(runtime, 'call-1')
  await turn

  assert.equal(findCall(runtime, 'call-1').status, 'completed')
  assert.equal(bridge.toolInvocations.length, 1)
  assert.deepEqual(requestRoles(bridge.chatRequests[1]), ['user', 'assistant', 'tool'])
  assert.equal(bridge.chatRequests[1].messages.at(-1).content, 'ok')
  assert.equal(lastAssistant(runtime).content, '写好了')
})

test('等待确认的工具：拒绝后不执行，模型收到拒绝结果', async () => {
  const { engine, bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime({ autoApproveTools: false })
  bridge.chatScript.push(callTools({ id: 'call-1', name: 'write', args: { path: 'a.txt', content: 'x' } }), reply('好的，不写了'))
  bridge.toolHandlers.write = async () => 'ok'

  const turn = send(runtime, '写个文件')
  await waitFor(() => findCall(runtime, 'call-1')?.status === 'waiting', 'tool waiting')
  engine.rejectTool(runtime, 'call-1')
  await turn

  assert.equal(findCall(runtime, 'call-1').status, 'rejected')
  assert.equal(bridge.toolInvocations.length, 0)
  assert.equal(bridge.chatRequests[1].messages.at(-1).content, '用户拒绝了此操作。')
})

test('开启自动执行会立即放行正在等待确认的工具', async () => {
  const { engine, bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime({ autoApproveTools: false })
  bridge.chatScript.push(callTools({ id: 'call-1', name: 'read', args: { path: 'a.txt' } }), reply('读完了'))
  bridge.toolHandlers.read = async () => 'content'

  const turn = send(runtime, '读文件')
  await waitFor(() => findCall(runtime, 'call-1')?.status === 'waiting', 'tool waiting')
  runtime.autoApproveTools = true
  engine.approvePendingCalls(runtime)
  await turn

  assert.equal(findCall(runtime, 'call-1').status, 'completed')
  assert.equal(lastAssistant(runtime).content, '读完了')
})

test('停止运行中的工具：通知 preload 取消，工具标记为已取消且不再请求模型', async () => {
  const { engine, bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime()
  bridge.chatScript.push(callTools({ id: 'call-1', name: 'bash', args: { command: 'sleep 100' } }))
  bridge.toolHandlers.bash = () => new Promise(() => {})

  const turn = send(runtime, '跑个长命令')
  await waitFor(() => findCall(runtime, 'call-1')?.status === 'running', 'tool running')
  await engine.stop(runtime)
  await turn

  const call = findCall(runtime, 'call-1')
  assert.equal(call.status, 'cancelled')
  assert.match(call.result, /用户已终止本轮对话/)
  assert.deepEqual(bridge.cancelledTools, ['call-1'])
  assert.equal(bridge.chatRequests.length, 1)
  assert.equal(runtime.busy, false)
  assert.equal(runtime.operationPromise, null)
})

test('停止流式回复：中止请求、保留已收到内容，并丢弃迟到的流事件', async () => {
  const { engine, bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime()
  let emitLate
  bridge.chatScript.push(({ emit }) => {
    emit({ type: 'content', delta: '已经收到的部分' })
    emitLate = () => emit({ type: 'content', delta: '迟到的内容' })
    return new Promise(() => {})
  })

  const turn = send(runtime, '写一篇长文')
  await waitFor(() => lastAssistant(runtime)?.content === '已经收到的部分', 'partial content flushed')
  const requestId = runtime.requestId
  await engine.stop(runtime)
  emitLate()
  await turn

  const assistant = lastAssistant(runtime)
  assert.deepEqual(bridge.aborted, [requestId])
  assert.equal(assistant.status, 'stopped')
  assert.equal(assistant.content, '已经收到的部分')
  assert.equal(runtime.busy, false)
})

test('瞬时错误按退避重试一次后成功', async () => {
  const { bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime()
  const transient = Object.assign(new Error('服务暂时不可用'), { code: 'SERVER', headers: { 'retry-after-ms': '1' } })
  bridge.chatScript.push(fail(transient), reply('恢复了'))

  await send(runtime, '你好')

  assert.equal(bridge.chatRequests.length, 2)
  assert.equal(lastAssistant(runtime).content, '恢复了')
  assert.equal(runtime.error, '')
  assert.equal(runtime.retryState.attempt, 0)
  // 重试复用同一个助手消息位置，不留下失败的空消息。
  assert.deepEqual(runtime.messages.map((message) => message.role), ['user', 'assistant'])
})

test('瞬时错误重试次数用完后结束本轮并显示错误', async () => {
  const { bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime()
  const transient = Object.assign(new Error('服务暂时不可用'), { code: 'SERVER', headers: { 'retry-after-ms': '1' } })
  bridge.chatScript.push(fail(transient), fail(transient), fail(transient), reply('不应该被请求'))

  await send(runtime, '你好')

  assert.equal(bridge.chatRequests.length, 3)
  assert.equal(runtime.error, '服务暂时不可用')
  assert.equal(runtime.busy, false)
  assert.equal(runtime.retryState.attempt, 0)
  // 空白的失败尝试不会作为助手消息留下。
  assert.deepEqual(runtime.messages.map((message) => message.role), ['user'])
})

/**
 * 预置一段足够长的已完成历史，使强制压缩有可摘要的旧 Turn。
 * @param {Record<string, any>} bridge 假桥接。
 * @returns {Array<Record<string, any>>} 历史消息。
 */
function seedLongHistory(bridge) {
  const history = [
    { id: 'old-user', turnId: 'old-turn', role: 'user', content: `旧问题：${'背景资料'.repeat(400)}`, timestamp: 1 },
    { id: 'old-assistant', turnId: 'old-turn', role: 'assistant', content: `旧回答：${'详细说明'.repeat(400)}`, status: 'completed', completedAt: 2 },
  ]
  bridge.executionSeed.c1 = history
  return history
}

test('上下文超限时强制压缩一次，然后用摘要重试同一步骤', async () => {
  const { bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime({ messages: [...seedLongHistory(bridge)] })
  const overflow = Object.assign(new Error('maximum context length exceeded'), { code: 'CONTEXT_WINDOW_EXCEEDED' })
  bridge.chatScript.push(fail(overflow), reply('基于摘要的回答'))
  bridge.summaryScript.push(reply('用户此前询问了背景资料，助手给出了详细说明。'))

  await send(runtime, '继续')

  assert.equal(bridge.summaryRequests.length, 1)
  assert.equal(bridge.chatRequests.length, 2)
  const retried = JSON.stringify(bridge.chatRequests[1].messages)
  assert.match(retried, /用户此前询问了背景资料/)
  assert.doesNotMatch(retried, /背景资料背景资料/)
  assert.equal(runtime.contextState.compactedThroughMessageId, 'old-assistant')
  assert.ok(runtime.messages.some((message) => message.kind === 'context-compaction'))
  assert.equal(lastAssistant(runtime).content, '基于摘要的回答')
  assert.equal(runtime.error, '')
})

test('压缩后仍然超限时不再重复压缩，本轮以错误结束', async () => {
  const { bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime({ messages: [...seedLongHistory(bridge)] })
  const overflow = Object.assign(new Error('maximum context length exceeded'), { code: 'CONTEXT_WINDOW_EXCEEDED' })
  bridge.chatScript.push(fail(overflow), fail(overflow), reply('不应该被请求'))
  bridge.summaryScript.push(reply('简短摘要。'))

  await send(runtime, '继续')

  assert.equal(bridge.summaryRequests.length, 1)
  assert.equal(bridge.chatRequests.length, 2)
  assert.equal(runtime.error, 'maximum context length exceeded')
  assert.equal(runtime.busy, false)
})

test('插话只在全部工具结果返回之后进入时间线', async () => {
  const { bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime()
  const first = deferred()
  const second = deferred()
  bridge.chatScript.push(
    callTools({ id: 'call-1', name: 'read', args: { path: 'a.txt' } }, { id: 'call-2', name: 'read', args: { path: 'b.txt' } }),
    reply('两个文件都读完了'),
  )
  bridge.toolHandlers.read = (args) => (args.path === 'a.txt' ? first.promise : second.promise)

  const turn = send(runtime, '读两个文件')
  await waitFor(() => findCall(runtime, 'call-1')?.status === 'running' && findCall(runtime, 'call-2')?.status === 'running', 'both tools running')
  await send(runtime, '顺便看看 c.txt', 'steering')
  assert.equal(runtime.pendingMessages.length, 1)
  first.resolve('A')
  await new Promise((resolve) => setImmediate(resolve))
  // 只有一个工具完成时插话仍留在 Inbox。
  assert.equal(runtime.pendingMessages.length, 1)
  second.resolve('B')
  await turn

  const timeline = runtime.messages.map((message) => (message.role === 'user' ? `user:${message.content}` : message.role))
  assert.deepEqual(timeline, ['user:读两个文件', 'assistant', 'tool', 'tool', 'user:顺便看看 c.txt', 'assistant'])
  assert.deepEqual(requestRoles(bridge.chatRequests[1]), ['user', 'assistant', 'tool', 'tool', 'user'])
  assert.equal(runtime.pendingMessages.length, 0)
  // 插话属于同一个 Turn。
  assert.equal(runtime.messages[4].turnId, runtime.messages[0].turnId)
})

test('运行中提交的普通消息排队，当前 Turn 结束后自动执行', async () => {
  const { bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime()
  const firstReply = deferred()
  bridge.chatScript.push(() => firstReply.promise, reply('第二个回答'))

  const turn = send(runtime, '第一个问题')
  await waitFor(() => runtime.requestId !== '', 'first request started')
  await send(runtime, '第二个问题')
  assert.deepEqual(runtime.pendingMessages.map((message) => message.placement), ['queued'])
  firstReply.resolve({ content: '第一个回答' })
  await turn

  const users = runtime.messages.filter((message) => message.role === 'user')
  assert.deepEqual(users.map((message) => message.content), ['第一个问题', '第二个问题'])
  assert.notEqual(users[0].turnId, users[1].turnId)
  assert.equal(lastAssistant(runtime).content, '第二个回答')
})

test('后台会话完成后显示未读标记，前台会话不显示', async () => {
  const background = createEngineHarness({ activeId: 'another' })
  const backgroundRuntime = background.createRuntime()
  background.bridge.chatScript.push(reply('后台完成'))
  await background.send(backgroundRuntime, '后台任务')
  assert.equal(backgroundRuntime.completedUnread, true)

  const foreground = createEngineHarness({ activeId: 'c1' })
  const foregroundRuntime = foreground.createRuntime()
  foreground.bridge.chatScript.push(reply('前台完成'))
  await foreground.send(foregroundRuntime, '前台任务')
  assert.equal(foregroundRuntime.completedUnread, false)
})

test('模型返回 usage 时 Turn token 统计按步骤累加并标记为精确值', async () => {
  const { bridge, createRuntime, send } = createEngineHarness()
  const runtime = createRuntime()
  bridge.chatScript.push(
    async () => ({ ...(await callTools({ id: 'call-1', name: 'read', args: { path: 'a.txt' } })()), usage: { prompt_tokens: 100, completion_tokens: 10 } }),
    reply('完成', { usage: { prompt_tokens: 150, completion_tokens: 20 } }),
  )
  bridge.toolHandlers.read = async () => 'A'

  await send(runtime, '读文件')

  assert.equal(runtime.turnTokenStats.inputTokens, 250)
  assert.equal(runtime.turnTokenStats.outputTokens, 30)
  assert.equal(runtime.turnTokenStats.exact, true)
})
