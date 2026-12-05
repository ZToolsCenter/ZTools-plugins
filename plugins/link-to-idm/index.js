'use strict';

/**
 * 链接转 IDM 下载 —— 页面逻辑
 *
 * 渲染进程没有 Node 权限，所有系统能力都通过 preload 暴露的 window.linkToIdm 调用。
 */

(function () {
  const api = window.linkToIdm
  const MAX_LOG = 10

  const el = {
    envBadge: document.getElementById('envBadge'),
    inputUrl: document.getElementById('inputUrl'),
    analyzeHint: document.getElementById('analyzeHint'),
    inputFileName: document.getElementById('inputFileName'),
    infoExtension: document.getElementById('infoExtension'),
    infoSize: document.getElementById('infoSize'),
    infoHost: document.getElementById('infoHost'),
    inputSaveDir: document.getElementById('inputSaveDir'),
    chkAutoSend: document.getElementById('chkAutoSend'),
    chkQueueOnly: document.getElementById('chkQueueOnly'),
    btnPaste: document.getElementById('btnPaste'),
    btnClear: document.getElementById('btnClear'),
    btnChooseDir: document.getElementById('btnChooseDir'),
    btnOpenDir: document.getElementById('btnOpenDir'),
    btnSend: document.getElementById('btnSend'),
    btnCopy: document.getElementById('btnCopy'),
    btnIdmSite: document.getElementById('btnIdmSite'),
    btnClearLog: document.getElementById('btnClearLog'),
    logList: document.getElementById('logList')
  }

  /** 当前分析结果 */
  let current = null
  /** 分析序号，用于丢弃过期结果 */
  let analyzeToken = 0

  /**
   * 追加一条操作记录。
   * @param {string} text 内容
   * @param {'info' | 'success' | 'error'} [kind] 类型
   * @returns {void}
   */
  function addLog(text, kind = 'info') {
    const empty = el.logList.querySelector('.log-empty')
    if (empty) empty.remove()

    const now = new Date()
    const pad = (value) => String(value).padStart(2, '0')
    const time = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds())

    const li = document.createElement('li')
    const timeSpan = document.createElement('span')
    timeSpan.className = 'log-time'
    timeSpan.textContent = time

    const textSpan = document.createElement('span')
    textSpan.className = 'log-text' + (kind === 'info' ? '' : ' ' + kind)
    textSpan.textContent = text

    li.appendChild(timeSpan)
    li.appendChild(textSpan)
    el.logList.insertBefore(li, el.logList.firstChild)

    while (el.logList.children.length > MAX_LOG) {
      el.logList.removeChild(el.logList.lastChild)
    }
  }

  /**
   * 格式化文件大小。
   * @param {number} bytes 字节数
   * @returns {string}
   */
  function formatSize(bytes) {
    const value = Number(bytes || 0)
    if (!value || value <= 0) return '未知'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    let size = value
    let index = 0
    while (size >= 1024 && index < units.length - 1) {
      size /= 1024
      index += 1
    }
    return (index === 0 ? size : size.toFixed(1)) + ' ' + units[index]
  }

  /**
   * 把分析结果渲染到界面。
   * @param {object | null} info analyze 结果
   * @returns {void}
   */
  function renderInfo(info) {
    current = info
    if (!info) {
      el.inputFileName.value = ''
      el.infoExtension.textContent = '—'
      el.infoSize.textContent = '未知'
      el.infoHost.textContent = '—'
      el.analyzeHint.textContent = ''
      return
    }
    if (!info.ok) {
      el.inputFileName.value = ''
      el.infoExtension.textContent = '—'
      el.infoSize.textContent = '未知'
      el.infoHost.textContent = '—'
      el.analyzeHint.textContent = info.reason || '链接无效'
      return
    }
    el.inputFileName.value = info.fileName || ''
    el.infoExtension.textContent = info.extension ? info.extension.toUpperCase() : '未知'
    el.infoSize.textContent = formatSize(info.contentLength)
    el.infoHost.textContent = info.host || '—'
    el.analyzeHint.textContent = info.nameSource === 'timestamp'
      ? '未能从链接得到文件名，已用时间戳命名'
      : ''
  }

  /**
   * 分析当前输入框里的链接。
   * @returns {Promise<void>}
   */
  async function analyzeInput() {
    const text = el.inputUrl.value.trim()
    if (!text) {
      renderInfo(null)
      return
    }

    const token = ++analyzeToken
    el.analyzeHint.textContent = '识别中…'

    let info
    try {
      info = await api.analyze(text)
    } catch (error) {
      if (token === analyzeToken) {
        el.analyzeHint.textContent = '识别失败: ' + (error && error.message ? error.message : error)
      }
      return
    }

    if (token !== analyzeToken) return
    renderInfo(info)
  }

  /**
   * 发送当前任务到 IDM。
   * @returns {Promise<void>}
   */
  async function doSend() {
    const url = el.inputUrl.value.trim()
    if (!url) {
      addLog('请先填入链接', 'error')
      return
    }

    el.btnSend.disabled = true
    try {
      const result = await api.send({
        url: current && current.ok ? current.url : url,
        fileName: el.inputFileName.value.trim(),
        saveDir: el.inputSaveDir.value.trim(),
        queueOnly: el.chkQueueOnly.checked
      })

      if (result.ok) {
        addLog(
          result.unverified
            ? '已提交给 IDM：' + result.fileName + '（请在 IDM 里确认是否已入队）'
            : '已发送到 IDM：' + result.fileName,
          'success'
        )
      } else {
        addLog(result.error || '发送失败', 'error')
      }
    } catch (error) {
      addLog('发送异常: ' + (error && error.message ? error.message : error), 'error')
    } finally {
      el.btnSend.disabled = false
    }
  }

  /**
   * 把设置里的自动发送/仅队列同步到控件。
   * @param {object} settings 设置
   * @returns {void}
   */
  function renderSettings(settings) {
    el.chkAutoSend.checked = Boolean(settings.autoSend)
    el.chkQueueOnly.checked = Boolean(settings.queueOnly)
  }

  /**
   * 初始化：读取环境与设置。
   * @returns {Promise<void>}
   */
  async function init() {
    if (!api) {
      el.envBadge.textContent = '宿主未就绪'
      el.envBadge.className = 'badge error'
      addLog('未检测到 ZTools 运行环境', 'error')
      return
    }

    let state
    try {
      state = api.getState()
    } catch (error) {
      el.envBadge.textContent = '读取失败'
      el.envBadge.className = 'badge error'
      addLog('读取环境失败: ' + (error && error.message ? error.message : error), 'error')
      return
    }

    if (state.env && state.env.idmFound) {
      el.envBadge.textContent = 'IDM 已就绪'
      el.envBadge.className = 'badge ok'
      el.envBadge.title = state.env.exePath
    } else {
      el.envBadge.textContent = '未找到 IDM'
      el.envBadge.className = 'badge error'
      el.envBadge.title = state.env ? state.env.exePath || '未检测到 IDMan.exe' : '未检测到 IDMan.exe'
      addLog('未找到 IDMan.exe，请确认已安装 IDM', 'error')
    }

    el.inputSaveDir.value = state.saveDir || ''
    renderSettings(state.settings || {})

    // 处理进入插件时带过来的待处理项
    const pending = state.pending
    if (pending) {
      if (pending.ok) {
        el.inputUrl.value = pending.url || ''
        renderInfo(pending)
        if (pending.handled) {
          const result = pending.result
          if (result && result.ok) {
            addLog(
              result.unverified
                ? '已提交给 IDM：' + result.fileName + '（请在 IDM 里确认是否已入队）'
                : '已发送到 IDM：' + result.fileName,
              'success'
            )
          } else if (result && result.error) {
            addLog(result.error, 'error')
          }
        }
      } else if (pending.raw) {
        el.inputUrl.value = pending.raw
        renderInfo(pending)
        addLog(pending.reason || '链接无效', 'error')
      }
      api.clearPending()
    }

    if (typeof api.onPendingChange === 'function') {
      api.onPendingChange((item) => {
        if (!item) return
        if (item.ok) {
          el.inputUrl.value = item.url || ''
          renderInfo(item)
        }
      })
    }

    if (typeof api.setHeight === 'function') {
      api.setHeight(560)
    }
  }

  // --- 事件绑定 ---

  el.inputUrl.addEventListener('input', () => {
    void analyzeInput()
  })

  el.inputUrl.addEventListener('paste', () => {
    // 粘贴后内容还没写入，等一拍再分析
    setTimeout(() => {
      void analyzeInput()
    }, 0)
  })

  el.btnPaste.addEventListener('click', async () => {
    let text = ''
    try {
      if (typeof api.readClipboardText === 'function') {
        text = await api.readClipboardText()
      }
    } catch {
      text = ''
    }
    if (!text) {
      addLog('剪贴板里没有文本，请手动粘贴', 'error')
      return
    }
    el.inputUrl.value = text
    await analyzeInput()
  })

  el.btnClear.addEventListener('click', () => {
    el.inputUrl.value = ''
    renderInfo(null)
  })

  el.btnChooseDir.addEventListener('click', () => {
    const dir = api.chooseDir()
    if (dir) {
      el.inputSaveDir.value = dir
      api.saveSettings({ saveDir: dir })
      addLog('保存目录已更新: ' + dir)
    }
  })

  el.btnOpenDir.addEventListener('click', () => {
    api.openFolder(el.inputSaveDir.value.trim())
  })

  el.btnSend.addEventListener('click', () => {
    void doSend()
  })

  el.btnCopy.addEventListener('click', () => {
    const url = el.inputUrl.value.trim()
    if (!url) {
      addLog('没有可复制的链接', 'error')
      return
    }
    if (api.copyText(url)) {
      addLog('链接已复制')
    } else {
      addLog('复制失败', 'error')
    }
  })

  el.btnIdmSite.addEventListener('click', () => {
    api.openIdmWebsite()
  })

  el.btnClearLog.addEventListener('click', () => {
    el.logList.innerHTML = ''
    const li = document.createElement('li')
    li.className = 'log-empty'
    li.textContent = '暂无记录'
    el.logList.appendChild(li)
  })

  el.chkAutoSend.addEventListener('change', () => {
    api.saveSettings({ autoSend: el.chkAutoSend.checked })
    addLog(el.chkAutoSend.checked ? '已开启粘贴后自动发送' : '已关闭粘贴后自动发送')
  })

  el.chkQueueOnly.addEventListener('change', () => {
    api.saveSettings({ queueOnly: el.chkQueueOnly.checked })
    addLog(el.chkQueueOnly.checked ? '已开启仅加入队列' : '已改为立即开始下载')
  })

  el.inputSaveDir.addEventListener('change', () => {
    api.saveSettings({ saveDir: el.inputSaveDir.value.trim() })
  })

  el.inputFileName.addEventListener('change', () => {
    if (current && current.ok) {
      current.fileName = el.inputFileName.value.trim()
    }
  })

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void doSend()
    }
  })

  void init()
})()
