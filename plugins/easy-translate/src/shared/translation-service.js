import { Message } from '@arco-design/web-vue'
import { languageResult } from './languages'
import { providerLabels } from './providers'

const errorFaces = [
  '(´⌒`｡)',
  `(๑•̀ㅂ•́)و✧`,
  `(ー_ー)!!`,
  `╮(╯▽╰)╭`,
  `(｡í _ ì｡)`,
  ` (╯°Д°)╯︵ ┻━┻`,
  `(╯ರ ~ ರ) ╯︵ ┻━┻`,
  `(ノ°ο°)ノ`,
  `(º Д º*)`,
  `(；￣Д￣) `,
  `(」ﾟヘﾟ)」`,
  `(っ °Д °;)っ`,
  `Ծ‸ Ծ `,
  `¯_(ツ)_/¯`,
  `(ಠ_ಠ)`,
]

const responseMessages = {
  200: '成功',
  503: '操作太快了, 点击重试再试一次吧',
  500: '出现了一些问题, 如果你确定服务信息填写无误, 点击重试再试一次吧',
  400: '参数信息不正确',
  401: '未配置密钥或密钥信息不完整',
  403: '请使用uTools来调用该接口',
  204: '请求已取消',
}

function serviceResponse(code, result = {}, detail = '') {
  const message = responseMessages[code] ?? '未知错误'
  if (code === 200) return { code, message, ...result }

  const face = errorFaces[Math.floor(Math.random() * errorFaces.length)]
  const error = `翻译失败：${detail || message} ${face}`
  return { code, message: error, text: code === 204 ? '' : error }
}

async function runCancelable(bridge, signal, task) {
  if (signal?.aborted) return
  const id = crypto.randomUUID()
  const cancel = () => bridge.cancel(id)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    return await task(id)
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}

function readImageData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export async function translateWithProvider(provider, { q: text, from, to, file, signal }) {
  const bridge = window.easyTranslate
  if (!bridge) return serviceResponse(403)
  if (signal?.aborted) return serviceResponse(204)
  const isImage = provider === 'baiduImg'

  if (!bridge.isConfigured(isImage ? 'baidu' : provider)) {
    const label = isImage ? '百度图片翻译' : providerLabels.get(provider)?.label
    return serviceResponse(
      401,
      {},
      `没有配置服务哦🚨, 我猜你大概率是没有填${label}的信息, 现在, 你应该马不停蹄的点击右下角的设置按钮, 去填写相关信息`,
    )
  }

  try {
    if (isImage) {
      const data = await readImageData(file)
      const result = await runCancelable(bridge, signal, (id) =>
        bridge.translateImage(id, { data, from, to }),
      )
      return result
        ? serviceResponse(200, { text: result.text, img: result.image })
        : serviceResponse(204)
    }

    const result = await runCancelable(bridge, signal, (id) =>
      bridge.translate(id, { provider, text, from, to }),
    )
    if (!result) return serviceResponse(204)
    return serviceResponse(200, {
      text: result.text.trim(),
      from: result.from ? languageResult(result.from) : undefined,
    })
  } catch (error) {
    return signal?.aborted ? serviceResponse(204) : serviceResponse(500, {}, error.message)
  }
}

export async function saveTranslatedImage(data) {
  try {
    if (await window.easyTranslate?.saveImage(data)) Message.success('保存成功')
  } catch (error) {
    Message.error(error.message)
  }
}
