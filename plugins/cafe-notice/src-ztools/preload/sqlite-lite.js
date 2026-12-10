'use strict'
/**
 * 极简只读 SQLite 读取器（纯 JS，不依赖 node:sqlite 或任何原生模块）。
 *
 * 为什么要自己写：ZTools 3.3.0 把 Electron 固定到 35.0.0-alpha.2，这版 Electron
 * 没有把 sqlite 内置模块编进 node（require('node:sqlite') 直接抛
 * "No such built-in module"），而采集 Windows 通知必须读
 * %LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db。
 *
 * 能力边界（够用即止，不做多余的事）：
 *   · 只读，支持 WAL 快照（数据库已连同 -wal 一起复制到临时目录）；
 *   · 只读普通 rowid 表（本项目只查 Notification / NotificationHandler），
 *     不支持 WITH ROWID 表、索引树、视图、触发器；
 *   · 支持溢出页（通知 Payload 可达数 KB）、64 位整数（超过 2^53 转十进制字符串）。
 */

const fs = require('node:fs')

const WAL_MAGIC = 0x377f0682 // 低位置 1 时校验和按小端计算
const SQLITE_MAGIC = 'SQLite format 3\u0000'
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE_BIG = -MAX_SAFE_BIG

function readVarint(buf, pos) {
  let value = 0n
  for (let i = 0; i < 9; i += 1) {
    const b = buf[pos + i]
    if (b === undefined) return [0n, pos + 9]
    if (i === 8) return [value * 256n + BigInt(b), pos + 9]
    if (b < 0x80) return [value * 128n + BigInt(b), pos + i + 1]
    value = value * 128n + BigInt(b & 0x7f)
  }
  return [0n, pos + 9]
}

function toJs(big) {
  return big >= MIN_SAFE_BIG && big <= MAX_SAFE_BIG ? Number(big) : big.toString()
}

function readInt(buf, pos, size) {
  let value = 0n
  for (let i = 0; i < size; i += 1) value = (value << 8n) | BigInt(buf[pos + i])
  const bits = BigInt(size * 8)
  if (value >= 1n << (bits - 1n)) value -= 1n << bits
  return value
}

/** serial type → [值, 占用字节数]；BLOB 返回 Buffer，TEXT 返回字符串 */
function decodeValue(buf, type, pos) {
  if (type === 0) return [null, 0]
  if (type >= 1 && type <= 6) {
    const size = [0, 1, 2, 3, 4, 6, 8][type]
    return [toJs(readInt(buf, pos, size)), size]
  }
  if (type === 7) return [buf.readDoubleBE(pos), 8]
  if (type === 8) return [0, 0]
  if (type === 9) return [1, 0]
  if (type >= 12) {
    const size = (type - 12) >> 1
    const raw = buf.subarray(pos, pos + size)
    // BLOB 直接给视图（Buffer.subarray 零拷贝）：Payload 可达数 KB，整表解码时
    // 逐行复制会让单次轮询的临时分配翻倍；视图只在解析期间存活，不影响释放
    return [type % 2 === 0 ? raw : new TextDecoder('utf-8').decode(raw), size]
  }
  return [null, 0] // 10/11 是内部保留类型
}

function decodeRecord(buf) {
  const [headerLen, headerEnd] = readVarint(buf, 0)
  const types = []
  let pos = headerEnd
  while (pos < Number(headerLen)) {
    const [t, next] = readVarint(buf, pos)
    types.push(Number(t))
    pos = next
  }
  let body = Number(headerLen)
  const values = []
  for (const type of types) {
    const [value, size] = decodeValue(buf, type, body)
    values.push(value)
    body += size
  }
  return values
}

const CONSTRAINT_RE = /^(constraint|primary\s+key|unique|check|foreign)\b/i

/** 从 CREATE TABLE 文本里取列名，并标出是 rowid 别名的 INTEGER PRIMARY KEY */
function parseColumns(sql) {
  const open = sql.indexOf('(')
  const close = sql.lastIndexOf(')')
  if (open < 0 || close <= open) return { names: [], rowidAlias: -1 }
  const body = sql.slice(open + 1, close)

  const parts = []
  let cur = ''
  let depth = 0
  let quote = null
  for (const ch of body) {
    if (quote) {
      cur += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '[') {
      quote = ']'
      cur += ch
      continue
    }
    if (ch === '(') depth += 1
    if (ch === ')') depth -= 1
    if (ch === ',' && depth === 0) {
      parts.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) parts.push(cur)

  const names = []
  let rowidAlias = -1
  for (const part of parts) {
    const def = part.trim()
    if (!def || CONSTRAINT_RE.test(def)) continue
    const m = /^(?:"([^"]*)"|'([^']*)'|`([^`]*)`|\[([^\]]*)\]|([^\s(]+))/.exec(def)
    if (!m) continue
    const name = m[1] || m[2] || m[3] || m[4] || m[5]
    if (/^integer\s+primary\s+key\b/i.test(def.slice(m[0].length).trim()) && rowidAlias < 0) {
      rowidAlias = names.length
    }
    names.push(name)
  }
  return { names, rowidAlias }
}

function cksum(buf, start, len, little, s0, s1) {
  for (let i = 0; i < len; i += 8) {
    const x0 = little ? buf.readUInt32LE(start + i) : buf.readUInt32BE(start + i)
    const x1 = little ? buf.readUInt32LE(start + i + 4) : buf.readUInt32BE(start + i + 4)
    s0 = (s0 + x0 + s1) >>> 0
    s1 = (s1 + x1 + s0) >>> 0
  }
  return [s0, s1]
}

/**
 * 打开一个 SQLite 文件（只读）。
 * @returns {null | { pageSize: number, table(name: string): { columns: string[], rows: any[][] } }}
 */
function open(file) {
  let main
  try {
    main = fs.readFileSync(file)
  } catch (e) {
    return null
  }
  if (main.length < 512 || main.toString('latin1', 0, 16) !== SQLITE_MAGIC) return null

  let pageSize = main.readUInt16BE(16)
  if (pageSize === 1) pageSize = 65536
  if (!(pageSize >= 512)) return null
  const usable = pageSize - (main[20] || 0)
  const overlay = new Map()
  let pageCount = main.readUInt32BE(28)

  // WAL：快照连同 -wal 一起复制，未 checkpoint 的页在这里才看得到
  try {
    const wal = fs.readFileSync(file + '-wal')
    if (wal.length >= 32 && (wal.readUInt32BE(0) & 0xfffffffe) === WAL_MAGIC) {
      const salt1 = wal.readUInt32BE(16)
      const salt2 = wal.readUInt32BE(20)
      const stored0 = wal.readUInt32BE(24)
      const stored1 = wal.readUInt32BE(28)
      // 校验和的字节序约定各家实现不一致，直接拿 WAL 头自校验来定：
      // 哪种字节序能对上就用哪种，都对不上说明 WAL 头已损坏，忽略 WAL。
      let little = null
      for (const candidate of [true, false]) {
        const [c0, c1] = cksum(wal, 0, 24, candidate, 0, 0)
        if (c0 === stored0 && c1 === stored1) {
          little = candidate
          break
        }
      }
      if (little !== null) {
        let s0 = stored0
        let s1 = stored1
        const frameSize = 24 + pageSize
        for (let off = 32; off + frameSize <= wal.length; off += frameSize) {
          const pgno = wal.readUInt32BE(off)
          const dbSize = wal.readUInt32BE(off + 4)
          if (wal.readUInt32BE(off + 8) !== salt1 || wal.readUInt32BE(off + 12) !== salt2) break
          ;[s0, s1] = cksum(wal, off, 8, little, s0, s1)
          ;[s0, s1] = cksum(wal, off + 24, pageSize, little, s0, s1)
          if (s0 !== wal.readUInt32BE(off + 16) || s1 !== wal.readUInt32BE(off + 20)) break
          if (pgno > 0) overlay.set(pgno, wal.subarray(off + 24, off + frameSize))
          if (dbSize > 0) pageCount = dbSize
        }
      }
    }
  } catch (e) {
    /* 没有 -wal 或已 checkpoint */
  }

  function page(pgno) {
    const hit = overlay.get(pgno)
    if (hit) return hit
    const start = (pgno - 1) * pageSize
    if (pgno < 1 || start + pageSize > main.length) return null
    return main.subarray(start, start + pageSize)
  }

  function leafCell(buf, off) {
    const [payloadLen, afterLen] = readVarint(buf, off)
    const [rowid, bodyPos] = readVarint(buf, afterLen)
    const size = Number(payloadLen)
    if (!(size >= 0)) return null
    const maxLocal = usable - 35
    const minLocal = Math.floor(((usable - 12) * 32) / 255) - 23
    let local = size
    if (size > maxLocal) {
      const k = minLocal + ((size - minLocal) % (usable - 4))
      local = k <= maxLocal ? k : minLocal
    }
    const parts = [buf.subarray(bodyPos, bodyPos + local)]
    let got = local
    if (local < size) {
      let next = buf.readUInt32BE(bodyPos + local)
      while (next && got < size) {
        const ob = page(next)
        if (!ob) break
        next = ob.readUInt32BE(0)
        const chunk = Math.min(usable - 4, size - got)
        parts.push(ob.subarray(4, 4 + chunk))
        got += chunk
      }
    }
    return { rowid: toJs(rowid), values: decodeRecord(Buffer.concat(parts, Math.min(got, size))) }
  }

  function tableRows(rootPage) {
    const rows = []
    const seen = new Set()
    const walk = (pgno) => {
      if (!pgno || seen.has(pgno) || seen.size > Math.max(pageCount, 1)) return
      seen.add(pgno)
      const buf = page(pgno)
      if (!buf) return
      const base = pgno === 1 ? 100 : 0
      const type = buf[base]
      const nCells = buf.readUInt16BE(base + 3)
      const ptrBase = base + (type === 0x05 ? 12 : 8)
      if (type === 0x0d) {
        for (let i = 0; i < nCells; i += 1) {
          const row = leafCell(buf, buf.readUInt16BE(ptrBase + i * 2))
          if (row) rows.push(row)
        }
      } else if (type === 0x05) {
        for (let i = 0; i < nCells; i += 1) walk(buf.readUInt32BE(buf.readUInt16BE(ptrBase + i * 2)))
        walk(buf.readUInt32BE(base + 8))
      }
    }
    walk(rootPage)
    return rows
  }

  let master = null
  function masterTables() {
    if (master) return master
    master = new Map()
    for (const row of tableRows(1)) {
      const [type, name, , rootPage, sql] = row.values
      if (String(type).toLowerCase() !== 'table') continue
      master.set(String(name).toLowerCase(), { rootPage: Number(rootPage), sql: String(sql || '') })
    }
    return master
  }

  return {
    pageSize,
    table(name) {
      const info = masterTables().get(String(name).toLowerCase())
      if (!info || !info.rootPage) return null
      const { names, rowidAlias } = parseColumns(info.sql)
      const rows = tableRows(info.rootPage).map((row) => {
        const values = row.values
        if (rowidAlias >= 0 && (values[rowidAlias] === null || values[rowidAlias] === undefined)) {
          values[rowidAlias] = row.rowid
        }
        return values
      })
      return { columns: names, rows }
    }
  }
}

module.exports = { open }