// 将 src-ztools 插件目录打包为 ZTools 可直接安装的 zip（plugin.json 位于 zip 根目录）
// 用法：node scripts/pack-zip.mjs
// 纯 Node 实现（zlib + 手写 ZIP 结构），不依赖任何外部压缩工具或 npm 包。
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pluginDir = path.join(root, 'src-ztools')
const pluginConfig = JSON.parse(readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))
const pkgJson = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = pluginConfig.version || pkgJson.version || '0.0.0'
const outDir = path.join(root, 'release')
const outFile = path.join(outDir, `${pluginConfig.name || pkgJson.name}-v${version}.zip`)

// ---------------- CRC32 ----------------
const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  CRC_TABLE[n] = c >>> 0
}
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function dosDateTime(date) {
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f)
  const day = (((date.getFullYear() - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f)
  return { time, day }
}

// 选择最新的助手可执行文件（构建时旧 exe 被占用会生成 WinMenuHelper.new*.exe），统一打包为 resources/WinMenuHelper.exe
function pickNewestHelper() {
  const resDir = path.join(pluginDir, 'resources')
  if (!existsSync(resDir)) return null
  let best = null
  let bestTime = -1
  for (const f of readdirSync(resDir)) {
    if (!/^WinMenuHelper(?:\.new(?:-\d+)?)?\.exe$/i.test(f)) continue
    const full = path.join(resDir, f)
    const st = statSync(full)
    if (st.isFile() && st.mtimeMs > bestTime) {
      best = full
      bestTime = st.mtimeMs
    }
  }
  return best
}

function collectEntries() {
  const entries = []
  const newestHelper = pickNewestHelper()
  const walk = (dir, relBase) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      const rel = relBase ? `${relBase}/${name}` : name
      const st = statSync(full)
      if (st.isDirectory()) {
        walk(full, rel)
        continue
      }
      if (!st.isFile()) continue
      // 跳过历史临时产物与隐藏文件
      if (/^resources\/WinMenuHelper(?:\.new(?:-\d+)?)?\.exe$/i.test(rel)) continue
      if (name.startsWith('.')) continue
      const data = readFileSync(full)
      entries.push({ name: rel, data, mtime: st.mtime })
    }
  }
  walk(pluginDir, '')
  if (newestHelper) {
    const st = statSync(newestHelper)
    entries.push({
      name: 'resources/WinMenuHelper.exe',
      data: readFileSync(newestHelper),
      mtime: st.mtime
    })
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return entries
}

function buildZip(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const raw = entry.data
    const crc = crc32(raw)
    const deflated = deflateRawSync(raw, { level: 9 })
    const useDeflate = deflated.length < raw.length
    const method = useDeflate ? 8 : 0
    const payload = useDeflate ? deflated : raw
    const { time, day } = dosDateTime(entry.mtime || new Date())

    // 本地文件头
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // UTF-8 文件名
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(day, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28) // extra len
    localParts.push(local, nameBuf, payload)

    // 中央目录头
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4) // version made by
    central.writeUInt16LE(20, 6) // version needed
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(day, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30) // extra len
    central.writeUInt16LE(0, 32) // comment len
    central.writeUInt16LE(0, 34) // disk start
    central.writeUInt16LE(0, 36) // internal attrs
    central.writeUInt32LE(0, 38) // external attrs
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, nameBuf)

    offset += local.length + nameBuf.length + payload.length
  }

  const centralSize = centralParts.reduce((n, b) => n + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

const entries = collectEntries()
if (!entries.some((e) => e.name === 'plugin.json')) {
  console.error('打包失败：src-ztools/plugin.json 不存在')
  process.exit(1)
}
if (!entries.some((e) => e.name === 'resources/WinMenuHelper.exe')) {
  console.warn('警告：未找到 resources/WinMenuHelper.exe，请先执行 build:helper')
}

mkdirSync(outDir, { recursive: true })
const zip = buildZip(entries)
writeFileSync(outFile, zip)

const rawSize = entries.reduce((n, e) => n + e.data.length, 0)
console.log(
  `已打包 ${path.relative(root, outFile)}（${entries.length} 个文件，原始 ${(rawSize / 1024).toFixed(1)} KB → zip ${(zip.length / 1024).toFixed(1)} KB）`
)
