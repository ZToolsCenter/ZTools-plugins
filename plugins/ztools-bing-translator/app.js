(function () {
  'use strict'

  var TRANSLATOR_URL = 'https://cn.bing.com/translatorv2/'
  var DEFAULT_URL_TEMPLATE =
    TRANSLATOR_URL + '?ref=TThis&text=%s&from=%f&to=%t'
  var URL_STORAGE_KEY = 'ztools-bing-translator.urlTemplate'
  // ZTools 默认窗口较窄，按桌面宽度排版后再缩小，避免必应页面错位。
  var VIRTUAL_WIDTH = 1050
  // 额外留出一点高度并裁掉底部，隐藏必应页面自带的横向滚动条。
  var BOTTOM_BLEED = 16
  var SAMPLE_TEXT = '窗口平铺'
  // 输入停顿后再刷新，避免每敲一个字就重新加载整个必应页面。
  var INPUT_DEBOUNCE_MS = 500
  var SUB_INPUT_PLACEHOLDER = '输入要翻译的文本…'
  var EMPTY_HINT = '在上方输入要翻译的文本'
  var QUICK_COMMANDS = ['fy', '必应翻译']
  // 在 ZTools 开发者工具 → 赞赏服务 创建商品后，把 PR 开头的商品 ID 填到这里。
  var DONATE_PRODUCT_ID = ''
  var STORAGE_KEY = 'ztools-bing-translator.languages'
  var DEFAULT_LANGUAGES = { from: 'zh-Hans', to: 'en' }
  var LANGUAGES = [
    { code: 'auto-detect', label: '自动检测' },
    { code: 'zh-Hans', label: '中文（简体）' },
    { code: 'zh-Hant', label: '中文（繁体）' },
    { code: 'en', label: '英语' },
    { code: 'ja', label: '日语' },
    { code: 'ko', label: '韩语' },
    { code: 'fr', label: '法语' },
    { code: 'de', label: '德语' },
    { code: 'es', label: '西班牙语' },
    { code: 'ru', label: '俄语' },
    { code: 'pt', label: '葡萄牙语' },
    { code: 'it', label: '意大利语' },
    { code: 'ar', label: '阿拉伯语' },
    { code: 'nl', label: '荷兰语' },
    { code: 'pl', label: '波兰语' },
    { code: 'tr', label: '土耳其语' },
    { code: 'th', label: '泰语' },
    { code: 'vi', label: '越南语' },
    { code: 'id', label: '印度尼西亚语' },
    { code: 'hi', label: '印地语' }
  ]

  var stage = document.getElementById('stage')
  var frame = document.getElementById('translator')
  var loading = document.getElementById('loading')
  var settingsToggle = document.getElementById('settings-toggle')
  var languagePanel = document.getElementById('language-panel')
  var fromSelect = document.getElementById('language-from')
  var toSelect = document.getElementById('language-to')
  var settingsDone = document.getElementById('settings-done')
  var urlTemplateInput = document.getElementById('url-template')
  var urlError = document.getElementById('url-error')
  var donateButton = document.getElementById('donate-button')
  var donateStatus = document.getElementById('donate-status')

  var languages = loadLanguages()
  var urlTemplate = loadUrlTemplate()
  var currentText = null
  var currentKey = null
  var inputTimer = null

  /**
   * 判断语言代码是否可用。
   * @param {unknown} code 语言代码。
   * @param {boolean} allowAuto 是否允许自动检测。
   * @returns {boolean} 是否可用。
   */
  function isLanguageCode(code, allowAuto) {
    return LANGUAGES.some(function (item) {
      return item.code === code && (allowAuto || item.code !== 'auto-detect')
    })
  }

  /**
   * 从本地存储读取用户选择的语言。
   * @returns {{ from: string, to: string }} 输入语言和输出语言。
   */
  function loadLanguages() {
    var saved = null
    try {
      saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null')
    } catch (error) {
      saved = null
    }

    var from =
      saved && isLanguageCode(saved.from, true) ? saved.from : DEFAULT_LANGUAGES.from
    var to = saved && isLanguageCode(saved.to, false) ? saved.to : DEFAULT_LANGUAGES.to
    return { from: from, to: to }
  }

  /**
   * 保存当前语言设置。
   * @returns {void} 无返回值。
   */
  function saveLanguages() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(languages))
    } catch (error) {
      // 本地存储不可用时只影响记忆功能，不影响本次翻译。
    }
  }

  /**
   * 把快捷命令后的参数从输入中提取出来。
   * @param {string} text 用户输入的原始文本。
   * @returns {string} 去掉快捷命令后的待翻译文本。
   */
  function parseQuickCommand(text) {
    var value = typeof text === 'string' ? text : ''
    var match = /^\s*fy[\s\u3000]+([\s\S]+)$/i.exec(value)
    if (match) return match[1].trim()
    return /^\s*(?:fy|必应翻译)\s*$/i.test(value) ? '' : null
  }

  /**
   * 根据进入方式整理待翻译文本。
   * @param {{ payload?: unknown, type?: unknown }} action 启动参数。
   * @returns {string} 待翻译文本。
   */
  function resolveEnterText(action) {
    var raw = action && typeof action.payload === 'string' ? action.payload : ''
    var quickText = parseQuickCommand(raw)
    if (quickText !== null) return quickText
    // 选中文本关键字进入时，搜索框内容只是关键字，不带待翻译文本。
    if (action && action.type === 'text') return ''
    return raw
  }

  /**
   * 判断自定义地址模板是否可用。
   * @param {unknown} template 地址模板。
   * @returns {boolean} 是否可用。
   */
  function isValidUrlTemplate(template) {
    if (typeof template !== 'string') return false
    var trimmed = template.trim()
    if (!trimmed || trimmed.indexOf('%s') === -1) return false

    try {
      var url = new URL(trimmed.replace(/%[sft]/g, 'x'))
      return url.protocol === 'http:' || url.protocol === 'https:'
    } catch (error) {
      return false
    }
  }

  /**
   * 从本地存储读取自定义地址模板。
   * @returns {string} 地址模板，无效时使用默认地址。
   */
  function loadUrlTemplate() {
    try {
      var saved = window.localStorage.getItem(URL_STORAGE_KEY)
      return isValidUrlTemplate(saved) ? saved.trim() : DEFAULT_URL_TEMPLATE
    } catch (error) {
      return DEFAULT_URL_TEMPLATE
    }
  }

  /**
   * 保存当前地址模板。
   * @returns {void} 无返回值。
   */
  function saveUrlTemplate() {
    try {
      window.localStorage.setItem(URL_STORAGE_KEY, urlTemplate)
    } catch (error) {
      // 本地存储不可用时只影响记忆功能，不影响本次翻译。
    }
  }

  /**
   * 生成必应翻译地址。
   * @param {string} text 需要翻译的文本。
   * @returns {string} 带文本和语言参数的翻译地址。
   */
  function buildTranslatorUrl(text) {
    var values = { s: text, f: languages.from, t: languages.to }
    return urlTemplate.replace(/%([sft])/g, function (match, key) {
      return encodeURIComponent(values[key])
    })
  }

  /**
   * 按当前容器大小调整 iframe 的排版宽度和缩放比例。
   * @returns {void} 无返回值。
   */
  function fitFrame() {
    var width = stage.clientWidth
    var height = stage.clientHeight
    if (!width || !height) return

    var virtualWidth = Math.max(VIRTUAL_WIDTH, width)
    var scale = width / virtualWidth
    var virtualHeight = (height + BOTTOM_BLEED) / scale

    frame.style.width = virtualWidth + 'px'
    frame.style.height = virtualHeight + 'px'
    frame.style.transform = 'scale(' + scale + ')'
  }

  /**
   * 在 iframe 中打开对应文本和语言的必应翻译页面。
   * @param {string} text 需要翻译的文本。
   * @returns {void} 无返回值。
   */
  function showTranslation(text) {
    var value = typeof text === 'string' ? text : ''
    clearTimeout(inputTimer)
    inputTimer = null

    var key =
      urlTemplate + '\n' + languages.from + '\n' + languages.to + '\n' + value
    if (key === currentKey) return

    currentKey = key
    currentText = value
    stage.classList.remove('is-ready', 'is-empty')

    if (value.trim() === '') {
      stage.classList.add('is-empty')
      loading.textContent = EMPTY_HINT
      return
    }

    loading.textContent = '正在打开必应翻译…'
    frame.src = buildTranslatorUrl(value)
  }

  /**
   * 处理用户在命令行（子输入框）中的输入变化。
   * @param {{ text?: unknown }} details 输入变化信息。
   * @returns {void} 无返回值。
   */
  function handleSubInputChange(details) {
    var value = details && typeof details.text === 'string' ? details.text : ''
    clearTimeout(inputTimer)

    if (value.trim() === '') {
      showTranslation('')
      return
    }

    inputTimer = setTimeout(function () {
      showTranslation(value)
    }, INPUT_DEBOUNCE_MS)
  }

  /**
   * 显示 ZTools 顶部命令行，让用户可以在插件打开时继续输入。
   * @param {string} text 需要填入命令行的初始文本。
   * @returns {void} 无返回值。
   */
  function enableSubInput(text) {
    var api = window.ztools
    if (!api || typeof api.setSubInput !== 'function') return

    api.setSubInput(handleSubInputChange, SUB_INPUT_PLACEHOLDER, true)
    if (typeof api.setSubInputValue === 'function') {
      api.setSubInputValue(text)
    }
  }

  /**
   * 处理 ZTools 进入插件事件。
   * @param {{ payload?: unknown, type?: unknown }} action 启动参数。
   * @returns {void} 无返回值。
   */
  function handlePluginEnter(action) {
    var text = resolveEnterText(action)
    enableSubInput(text)
    showTranslation(text)
  }

  /**
   * 设置下拉框选项。
   * @returns {void} 无返回值。
   */
  function fillLanguageOptions() {
    LANGUAGES.forEach(function (item) {
      if (item.code !== 'auto-detect') {
        toSelect.appendChild(new Option(item.label, item.code))
      }
      fromSelect.appendChild(new Option(item.label, item.code))
    })
    fromSelect.value = languages.from
    toSelect.value = languages.to
  }

  /**
   * 打开或关闭语言设置面板。
   * @param {boolean} open 是否打开。
   * @returns {void} 无返回值。
   */
  function setPanelOpen(open) {
    if (open) {
      fromSelect.value = languages.from
      toSelect.value = languages.to
      urlTemplateInput.value = urlTemplate
      urlError.textContent = ''
      urlError.hidden = true
      donateStatus.textContent = ''
    }
    languagePanel.hidden = !open
    settingsToggle.setAttribute('aria-expanded', open ? 'true' : 'false')
  }

  /**
   * 应用语言设置并刷新当前翻译。
   * @returns {void} 无返回值。
   */
  function applyLanguageSettings() {
    languages = { from: fromSelect.value, to: toSelect.value }
    saveLanguages()
    if (currentText !== null) showTranslation(currentText)
  }

  /**
   * 保存自定义地址模板并刷新当前翻译。
   * @returns {void} 无返回值。
   */
  function applyUrlTemplate() {
    var candidate = urlTemplateInput.value.trim()
    if (candidate === '') candidate = DEFAULT_URL_TEMPLATE
    if (!isValidUrlTemplate(candidate)) {
      urlError.textContent = '请输入以 http:// 或 https:// 开头、并包含 %s 的地址'
      urlError.hidden = false
      urlTemplateInput.focus()
      return false
    }

    var changed = candidate !== urlTemplate
    urlTemplate = candidate
    urlTemplateInput.value = urlTemplate
    urlError.textContent = ''
    urlError.hidden = true
    saveUrlTemplate()
    if (changed && currentText !== null) showTranslation(currentText)
    return true
  }

  /**
   * 生成赞赏订单号。
   * @returns {string} 订单号。
   */
  function createOrderNo() {
    var random = ''
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      random = window.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    } else {
      random = Math.random().toString(36).slice(2, 18)
    }
    return 'support-' + Date.now().toString(36) + '-' + random
  }

  /**
   * 更新打赏状态提示。
   * @param {string} text 提示文本。
   * @returns {void} 无返回值。
   */
  function setDonateStatus(text) {
    donateStatus.textContent = text
  }

  /**
   * 调用 ZTools 赞赏支付 API，打开微信扫码支付窗口。
   * @returns {void} 无返回值。
   */
  function handleDonate() {
    var api = window.ztools
    if (!api || typeof api.requestPayment !== 'function') {
      setDonateStatus('请在 ZTools 客户端内使用打赏功能')
      return
    }
    if (!DONATE_PRODUCT_ID) {
      setDonateStatus('赞赏服务尚未开通，感谢你的支持')
      return
    }

    var paid = false
    donateButton.disabled = true
    setDonateStatus('正在创建赞赏订单…')

    function onFail(error) {
      donateButton.disabled = false
      setDonateStatus(
        '发起赞赏失败：' + (error && error.message ? error.message : '请稍后再试')
      )
    }

    try {
      var result = api.requestPayment(
        {
          productId: DONATE_PRODUCT_ID,
          orderNo: createOrderNo(),
          ext: { scene: 'plugin-sponsorship' }
        },
        function () {
          paid = true
          donateButton.disabled = false
          setDonateStatus('感谢你的打赏！')
        }
      )
      if (result && typeof result.then === 'function') {
        result.then(function () {
          donateButton.disabled = false
          if (!paid) setDonateStatus('请在弹出窗口内用微信扫码完成支付')
        }, onFail)
      } else {
        donateButton.disabled = false
      }
    } catch (error) {
      onFail(error)
    }
  }

  donateButton.addEventListener('click', handleDonate)

  settingsToggle.addEventListener('click', function () {
    setPanelOpen(languagePanel.hidden)
  })

  settingsDone.addEventListener('click', function () {
    if (!applyUrlTemplate()) return
    setPanelOpen(false)
    settingsToggle.focus()
  })

  fromSelect.addEventListener('change', applyLanguageSettings)
  toSelect.addEventListener('change', applyLanguageSettings)

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !languagePanel.hidden) {
      setPanelOpen(false)
    }
  })

  frame.addEventListener('load', function () {
    if (currentText && currentText.trim() !== '') {
      stage.classList.add('is-ready')
    }
  })

  window.addEventListener('resize', fitFrame)
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(fitFrame).observe(stage)
  }
  fillLanguageOptions()
  fitFrame()

  if (window.ztools && typeof window.ztools.onPluginEnter === 'function') {
    window.ztools.onPluginEnter(handlePluginEnter)
  } else {
    // 直接用浏览器打开 index.html 时，用示例文本预览。
    showTranslation(SAMPLE_TEXT)
  }
})()
