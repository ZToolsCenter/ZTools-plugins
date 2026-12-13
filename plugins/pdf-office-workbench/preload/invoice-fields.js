// 票号始终按文本处理。金额的校验、查重后的汇总和导出均以分为单位。
function cents(input) {
  const value = String(input ?? '').trim()
  if (!/^-?\d{1,10}(?:\.\d{1,2})?$/.test(value)) return null
  const [whole, fraction = ''] = value.replace('-', '').split('.')
  return (Number(whole) * 100 + Number(fraction.padEnd(2, '0'))) * (value.startsWith('-') ? -1 : 1)
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
}

// PDF 可能把标签、币种和数字拆到不同行。仅识别紧随明确价税标签的
// 数字，不把表格其他字段旁的「小写」当总额，也不跨字段搜索数字。
function amountAfterLabel(tail) {
  const value = tail.replace(/\s+/g, ' ').trimStart()
    .replace(/^:?\s*/, '')
    .replace(/^\(大写\)\s*:?[\s人民币负零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿圆元角分整正]{0,64}/, '')
    .replace(/^(?:\(小写\)|小写)\s*:?\s*/, '')
  const match = /^(-?)\s*(?:[¥$]|人民币)?\s*(-?[\d,.]+)(?![\d,.]|e[+-]?\d|%)/i.exec(value)
  if (!match) return ''
  const raw = match[1] + match[2]
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw)) return ''
  return raw.replaceAll(',', '')
}

function invoiceAmount(source) {
  const labels = /价\s*税\s*合\s*计|含\s*税\s*金\s*额|(?:金额|合计)\s*\(含税\)|(?:Invoice\s*|Grand\s*)?Total(?:\s*Amount)?/gi
  let amount = ''
  for (const label of source.matchAll(labels)) {
    const prefix = source.slice(Math.max(0, label.index - 32), label.index)
    if (/^[a-z]/i.test(label[0])) {
      if (/[a-z]$/i.test(prefix) || /\b(?:sub|net|tax)[\s_\p{Dash_Punctuation}]*$/iu.test(prefix)) continue
    } else if (/(?:(?:不|未|非)包?|小计[:(]*)$/.test(prefix.replace(/\s/g, ''))) continue

    const offset = label.index + label[0].length
    const candidate = amountAfterLabel(source.slice(offset, offset + 160))
    const total = cents(candidate)
    if (total === null) continue
    // 重复打印的相同总额允许精度不同；冲突时清空，交给复核表手填。
    if (amount && cents(amount) !== total) return ''
    if (!amount) amount = candidate
  }
  return amount
}

function parseFields(text) {
  const normalized = String(text).normalize('NFKC')
  const source = normalized.replace(/[\t \u00a0]/g, '')
  const numbers = [...source.matchAll(/(?:发票号(?:码)?|票据号码|Invoice(?:No\.?|Number))[:#]?\s*(\d{8,20})(?!\d)/gi)].map(match => match[1])
  if (new Set(numbers).size > 1) return { error: '多票请先拆分' }
  const number = numbers[0] || ''
  const code = source.match(/(?:发票代码|InvoiceCode):?\s*(\d{10,12})(?!\d)/i)?.[1] || ''
  const match = source.match(/(?:开票日期|开具日期|(?:Invoice)?Date):?\s*(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/i)
  const date = match ? [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-') : ''
  const amount = invoiceAmount(normalized)
  const tax = source.match(/(?:税额合计|合计税额|税额|Tax):?\s*[¥￥$]?(-?[\d,]+(?:\.\d{1,2})?)(?![\d.])/i)?.[1]
  const buyer = source.match(/(?:购买方(?:信息)?(?:名称)?|Buyer):?\s*([^\r\n]{1,100})/i)?.[1]
  return {
    code, number, date: validDate(date) ? date : '',
    amount, tax: (tax || '').replaceAll(',', ''),
    buyer: (buyer || '').split(/(?:销售方|纳税人识别号|统一社会信用代码|开户行|TaxID)/i)[0].replace(/^名称:/, '').slice(0, 80)
  }
}

function review(rows) {
  const seen = new Set()
  const hashes = new Set()
  let total = 0, count = 0, duplicates = 0
  const result = rows.map(row => {
    const key = [row.code, row.number].join(':')
    const amount = cents(row.amount)
    let issue = ''
    if (row.excluded) issue = '已排除'
    else if (row.error) issue = row.error
    else if (!/^\d{8,20}$/.test(row.number) || (row.code && !/^\d{10,12}$/.test(row.code))) issue = '核对票号或代码'
    else if (!validDate(row.date)) issue = '核对日期'
    else if (amount === null || (row.tax && cents(row.tax) === null)) issue = '核对金额或税额'
    else if (seen.has(key) || (row.hash && hashes.has(row.hash))) {
      issue = '重复发票'
      duplicates++
    } else {
      seen.add(key)
      if (row.hash) hashes.add(row.hash)
      total += amount
      count++
    }
    return { ...row, issue }
  })
  return { rows: result, total, count, duplicates }
}

module.exports = { cents, parseFields, review }
