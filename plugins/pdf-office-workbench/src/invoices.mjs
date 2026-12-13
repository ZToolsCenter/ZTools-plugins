import { extractText } from './invoice-reader.mjs'

const labels = { number: '发票号码', code: '发票代码', date: '开票日期', amount: '价税合计', tax: '税额', buyer: '购买方' }

export function mountInvoices({ services, files, onChoose }) {
  const api = services?.invoices
  const $ = selector => document.querySelector(selector)
  const panel = $('#invoices')
  const ledger = $('#ledger')
  let records = []
  let running = false
  let generation = 0
  let output = ''
  let valid = []

  function message(text, failure = false) {
    $('#batch-status').textContent = text
    $('#batch-status').classList.toggle('error', failure)
  }
  function update() {
    const result = api?.review(records) || { rows: [], total: 0, count: 0, duplicates: 0 }
    valid = result.rows.filter(row => !row.issue)
    $('#batch-total').textContent = '¥' + (result.total / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    $('#batch-count').textContent = result.count + ' 份可导出 · ' + result.duplicates + ' 份重复 · 共 ' + files().length + ' 份'
    $('#batch-open').hidden = !output
    $('#batch-empty').hidden = records.length > 0
    $('#batch-empty').textContent = files().length ? '点击「识别队列」读取每份 PDF 的票据字段。' : '先选择 PDF 发票，或从超级面板添加文件。'
    $('#batch-scroll').hidden = !records.length
    $('#scan').disabled = running || !files().length
    $('#batch-choose').disabled = running
    $('#batch-back').disabled = running
    $('#batch-actions').disabled = running || !result.count
    for (const [index, row] of result.rows.entries()) {
      const tr = ledger.children[index]
      tr.querySelector('output').textContent = row.issue || '可导出'
      tr.className = row.issue ? 'pending' : ''
    }
  }

  function reset(keepExisting = true) {
    generation++
    const active = new Set(files().map(file => file.invoiceId))
    const previous = keepExisting ? records.filter(row => active.has(row.id)) : []
    records = []
    output = ''
    const wasBusy = running
    ledger.replaceChildren()
    previous.forEach(append)
    const hasNew = previous.length && previous.length < files().length
    message(wasBusy ? '文件队列已变化，请重新识别。' : hasNew ? '点击「识别队列」读取新添加的文件，已核对信息将保留。' : '')
    update()
  }

  function append(row) {
    const tr = document.createElement('tr')
    const td = () => tr.appendChild(document.createElement('td'))
    const name = td()
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.setAttribute('aria-label', '纳入 ' + row.name)
    check.checked = !row.excluded
    check.disabled = !!row.error
    check.onchange = () => { row.excluded = !check.checked; update() }
    const title = document.createElement('span')
    title.textContent = row.name
    title.title = row.name
    name.append(check, title)
    const status = td()
    status.appendChild(document.createElement('output'))
    if (row.note) {
      status.title = row.note
      status.setAttribute('aria-description', row.note)
    }
    for (const [key, label] of Object.entries(labels)) {
      const input = document.createElement('input')
      input.setAttribute('aria-label', label + ' ' + row.name)
      input.value = row[key] || ''
      input.disabled = !!row.error
      input.maxLength = key === 'number' ? 20 : 80
      input.placeholder = ['buyer', 'code', 'tax'].includes(key) ? '选填' : key === 'date' ? 'YYYY-MM-DD' : '待核对'
      input.oninput = () => { row[key] = input.value.trim(); update() }
      td().append(input)
    }
    ledger.append(tr)
    records.push(row)
  }

  async function scan() {
    if (running) return
    const processed = new Set(records.map(row => row.id))
    let queue = files().filter(file => !processed.has(file.invoiceId))
    if (files().length > 300) return message('每次最多识别 300 份，请分批添加。', true)
    if (!queue.length) {
      if (!window.confirm('重新识别将清除手动修正和排除记录，继续吗？')) return
      queue = [...files()]
      reset(false)
    }
    running = true
    const current = generation
    update()
    try {
      for (const [i, file] of queue.entries()) {
        message('正在读取 ' + (i + 1) + ' / ' + queue.length + '　' + file.name)
        const row = { id: file.invoiceId, name: file.name }
        try {
          const { hash, bytes } = await api.read(row.id)
          row.hash = hash
          const text = await extractText(bytes)
          Object.assign(row, api.parseFields(text))
          if (!text.trim()) row.note = '未找到文字层，请按原件手动填写。'
        } catch (e) {
          row.error = '读取失败'
          row.note = e.message
        }
        if (current !== generation) return
        append(row)
        update()
      }
      message('请核对票号、日期和价税合计。扫描件可手填，重复或待核对行不会导出。')
    } finally { running = false; update() }
  }

  async function save(mode) {
    if (running || !valid.length) return
    running = true
    ledger.inert = true
    output = ''
    const current = generation
    update()
    message('请选择保存目录…')
    try {
      const result = await api.export(valid, Number($('#per-page').value), mode)
      if (current !== generation) return
      if (!result) return message('已取消导出。')
      output = result.path
      message('已导出 ' + result.count + ' 份发票' + (result.pages ? '，共 ' + result.pages + ' 页' : '') + '。原文件保持不变。')
    } catch (error) { message(error.message, true) }
    finally { running = false; ledger.inert = false; update() }
  }

  function show() {
    $('#tools').hidden = true
    $('#header-actions').hidden = true
    panel.hidden = false
    update()
    $('#batch-choose').focus()
  }
  $('#batch-back').onclick = () => {
    panel.hidden = true
    $('#tools').hidden = false
    $('#header-actions').hidden = false
    $('#batch-show').focus()
  }
  $('#batch-show').onclick = show
  $('#batch-choose').onclick = onChoose
  $('#batch-open').onclick = () => output && services.reveal(output)
  $('#scan').onclick = () => scan().catch(error => message(error.message, true))
  for (const button of document.querySelectorAll('[data-export]')) button.onclick = () => save(button.dataset.export)
  return { reset, show }
}
