import { ref } from 'vue'
import { buildClipboardPayload } from '../utils/clipboardPayload.js'

// 兼容旧版布尔返回值和 ZTools 3.3.0 的结果对象，明确的失败标记优先。
const isSuccessful = result => result === true ||
  (result?.success === true && result.ok !== false && !result.error)

// 每次操作只调用一个写入接口。即使宿主报错，目标窗口也可能已经收到粘贴。
async function writeOnce(clipboard, items, { fromFavorites, shouldPaste, separator }) {
  try {
    let result
    if (items.length === 1 && !fromFavorites) {
      result = await clipboard.write(items[0].id, shouldPaste)
    } else {
      const payload = buildClipboardPayload(items, separator)
      if (!payload) {
        if (items.some(item => item.type === 'text' && typeof item.content !== 'string')) {
          return '部分记录只有摘要，请单独复制原记录。'
        }
        return '无法写入所选内容，请重新选择。'
      }
      result = await clipboard.writeContent(payload, shouldPaste)
    }
    if (isSuccessful(result)) return ''
  } catch {
    // 异常和失败返回值都可能包含正文或文件路径，只向页面传递固定文案。
  }
  return shouldPaste ? '粘贴失败，请先检查目标窗口。' : '复制失败，请重试。'
}

export async function deleteBatch(clipboard, items) {
  // 单条同步抛错也不能中断后续删除。只汇总数量，不转发拒绝原因或返回值。
  const results = await Promise.allSettled(items.map(async item =>
    isSuccessful(await clipboard.delete(item.id))
  ))
  return results.filter(result => result.status === 'rejected' || !result.value).length
}

export function useClipboardActions(clipboard) {
  const actionError = ref('')
  let revision = 0
  let timer

  function resetActionNotice() {
    revision++
    clearTimeout(timer)
    actionError.value = ''
  }

  async function run(action) {
    resetActionNotice()
    const request = revision
    const message = await action()
    if (request !== revision || !message) return
    actionError.value = message
    timer = setTimeout(resetActionNotice, 4000)
  }

  const write = (items, options) => run(() => writeOnce(clipboard, items, options))
  const deleteHistory = items => run(async () => {
    const failed = await deleteBatch(clipboard, items)
    return failed ? `有 ${failed} 条记录删除失败。` : ''
  })
  return { write, deleteHistory, actionError, resetActionNotice }
}
