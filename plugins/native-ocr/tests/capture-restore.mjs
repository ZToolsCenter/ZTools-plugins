// 「截图并 OCR 识别」后恢复主界面的回归测试 —— node tests/capture-restore.mjs
//
// 背景：宿主 ztools.screenCapture 会隐藏主窗口，并在截图结束后「保持隐藏」
//（ZTools resources/preload.js 注释原文：「结束后保持主窗口隐藏」）。
// 用户截完图看不到 OCR 结果，必须重新唤起插件。约定：截图回调里必须立刻
// showMainWindow 把主界面恢复，且取消截图（image 为空）也要恢复。
//
// App.vue 做了组件编译校验，这里锁的是行为约定本身。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const source = readFileSync(path.join(root, 'src', 'App.vue'), 'utf8')

let passed = 0
let failed = 0

function test(name, fn) {
  try {
    fn()
    passed++
    console.log(`  \u2713 ${name}`)
  } catch (error) {
    failed++
    console.log(`  \u2717 ${name}`)
    console.log(`      ${error.message}`)
  }
}

console.log('capture-restore')

// 截取 captureScreen 函数体（到下一个顶层函数定义为止），避免命中别处的 showMainWindow。
function captureScreenBody() {
  const start = source.indexOf('function captureScreen()')
  assert.ok(start >= 0, '未找到 captureScreen')
  const rest = source.slice(start)
  const next = rest.search(/\n(?:async )?function /)
  return next > 0 ? rest.slice(0, next) : rest
}

const body = captureScreenBody()

test('\u2605 截图回调必须恢复主界面（showMainWindow）', () => {
  // 恢复逻辑抽成了相邻的辅助函数，断言两段：captureScreen 调它，它调 showMainWindow。
  assert.match(body, /restoreMainWindowAfterCapture\(\)/, 'captureScreen 内未调用恢复函数')
  const helper = source.match(/function restoreMainWindowAfterCapture\(\)[\s\S]*?\n\}/)
  assert.ok(helper, '未找到 restoreMainWindowAfterCapture 定义')
  assert.match(helper[0], /showMainWindow/, '恢复函数内没有调用 showMainWindow')
})

test('\u2605 取消截图（image 为空）也必须恢复主界面', () => {
  // restore 必须在 `if (image)` 分支之前被调用。
  const restoreAt = body.indexOf('restoreMainWindowAfterCapture()')
  const guardAt = body.indexOf('if (image)')
  assert.ok(restoreAt >= 0, '未调用 restoreMainWindowAfterCapture')
  assert.ok(guardAt > restoreAt, '恢复必须在识别分支之前，否则取消截图不会恢复')
})

test('截图异常/取消时同样恢复（catch 分支）', () => {
  assert.match(body, /\.catch\(/, '未处理 screenCapture 返回的 Promise 拒绝')
})

test('\u2605 截图命令进入时必须先隐藏主界面（否则弹窗遮挡要截的区域）', () => {
  const start = source.indexOf('async function consumeAction')
  assert.ok(start >= 0, '未找到 consumeAction')
  const branch = source.slice(start)
  const hideAt = branch.indexOf('hideMainWindowForCapture()')
  const timerAt = branch.indexOf('setTimeout(captureScreen')
  assert.ok(hideAt >= 0, 'consumeAction 未调用 hideMainWindowForCapture')
  assert.ok(timerAt > hideAt, '必须先隐藏主窗口，再启动截图')
  const helper = source.match(/function hideMainWindowForCapture\(\)[\s\S]*?\n\}/)
  assert.ok(helper, '未找到 hideMainWindowForCapture 定义')
  assert.match(helper[0], /hideMainWindow/, '隐藏函数内没有调用 hideMainWindow')
})

test('\u2605 隐藏到截图之间必须留出等待且小于宿主 250ms 重新取帧窗口', () => {
  const m = source.match(/const CAPTURE_HIDE_DELAY_MS = (\d+)/)
  assert.ok(m, '未找到 CAPTURE_HIDE_DELAY_MS')
  const ms = Number(m[1])
  assert.ok(ms >= 80, `等待过短（${ms}ms），宿主可能来不及完成隐藏`)
  assert.ok(ms < 250, `等待过长（${ms}ms），超出宿主「刚隐藏」窗口，会复用隐藏前的旧帧`)
})

test('仍通过宿主 screenCapture 截图（不改为自建选区）', () => {
  assert.match(body, /screenCapture\(/)
})

console.log(`${passed} 通过 / ${failed} 失败`)
if (failed > 0) process.exit(1)
