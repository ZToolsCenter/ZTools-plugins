// Packs src-ztools/ (plugin root) into a distributable zip with no external deps.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pluginDir = path.join(rootDir, 'src-ztools')
const outDir = path.join(rootDir, 'out')

const pluginJsonPath = path.join(pluginDir, 'plugin.json')
if (!existsSync(pluginJsonPath)) {
  console.error('[zip] 缺少 src-ztools/plugin.json，请先构建插件')
  process.exit(1)
}

const pluginJson = JSON.parse(readFileSync(pluginJsonPath, 'utf8'))
const packageJson = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
if (pluginJson.version !== packageJson.version) {
  console.warn(
    `[zip] 警告：package.json (${packageJson.version}) 与 plugin.json (${pluginJson.version}) 版本不一致，zip 名称使用 plugin.json。`
  )
}

const required = ['plugin.json', 'logo.png', 'preload/services.js', 'dist/index.html']
for (const file of required) {
  if (!existsSync(path.join(pluginDir, file))) {
    console.error(`[zip] 缺少插件文件：src-ztools/${file}，请先执行构建`)
    process.exit(1)
  }
}

const zipName = `${pluginJson.name}-${pluginJson.version}.zip`
const zipPath = path.join(outDir, zipName)
const tempZipPath = path.join(outDir, `.${zipName}.tmp`)

function collectFiles(dir, baseDir = dir, list = []) {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      collectFiles(full, baseDir, list)
    } else if (entry.isFile()) {
      const name = entry.name
      if (name === '.DS_Store' || name === 'Thumbs.db' || name.endsWith('.zip') || name.endsWith('.tmp')) continue
      const relative = path.relative(baseDir, full).split(path.sep).join('/')
      list.push({ full, relative })
    }
  }
  return list
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buffer[i]) & 0xff]
  }
  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear())
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)
  const dateValue = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  return { time, dateValue }
}

const files = collectFiles(pluginDir)
const localParts = []
const centralParts = []
let offset = 0

for (const file of files) {
  const data = readFileSync(file.full)
  const stat = statSync(file.full)
  const { time, dateValue } = dosDateTime(stat.mtime)
  const nameBuffer = Buffer.from(file.relative, 'utf8')
  const crc = crc32(data)
  const deflated = zlib.deflateRawSync(data, { level: 9 })
  const useDeflate = deflated.length < data.length
  const payload = useDeflate ? deflated : data
  const method = useDeflate ? 8 : 0
  const flags = 0x0800 // UTF-8 filenames

  const localHeader = Buffer.alloc(30)
  localHeader.writeUInt32LE(0x04034b50, 0)
  localHeader.writeUInt16LE(20, 4) // version needed
  localHeader.writeUInt16LE(flags, 6)
  localHeader.writeUInt16LE(method, 8)
  localHeader.writeUInt16LE(time, 10)
  localHeader.writeUInt16LE(dateValue, 12)
  localHeader.writeUInt32LE(crc, 14)
  localHeader.writeUInt32LE(payload.length, 18)
  localHeader.writeUInt32LE(data.length, 22)
  localHeader.writeUInt16LE(nameBuffer.length, 26)
  localHeader.writeUInt16LE(0, 28) // extra length

  localParts.push(localHeader, nameBuffer, payload)

  const centralHeader = Buffer.alloc(46)
  centralHeader.writeUInt32LE(0x02014b50, 0)
  centralHeader.writeUInt16LE(20, 4) // version made by
  centralHeader.writeUInt16LE(20, 6) // version needed
  centralHeader.writeUInt16LE(flags, 8)
  centralHeader.writeUInt16LE(method, 10)
  centralHeader.writeUInt16LE(time, 12)
  centralHeader.writeUInt16LE(dateValue, 14)
  centralHeader.writeUInt32LE(crc, 16)
  centralHeader.writeUInt32LE(payload.length, 20)
  centralHeader.writeUInt32LE(data.length, 24)
  centralHeader.writeUInt16LE(nameBuffer.length, 28)
  centralHeader.writeUInt16LE(0, 30) // extra length
  centralHeader.writeUInt16LE(0, 32) // comment length
  centralHeader.writeUInt16LE(0, 34) // disk number start
  centralHeader.writeUInt16LE(0, 36) // internal attrs
  centralHeader.writeUInt32LE(0, 38) // external attrs
  centralHeader.writeUInt32LE(offset, 42) // local header offset
  centralParts.push(centralHeader, nameBuffer)

  offset += localHeader.length + nameBuffer.length + payload.length
}

const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)
const endOfCentral = Buffer.alloc(22)
endOfCentral.writeUInt32LE(0x06054b50, 0)
endOfCentral.writeUInt16LE(0, 4)
endOfCentral.writeUInt16LE(0, 6)
endOfCentral.writeUInt16LE(files.length, 8)
endOfCentral.writeUInt16LE(files.length, 10)
endOfCentral.writeUInt32LE(centralSize, 12)
endOfCentral.writeUInt32LE(offset, 16)
endOfCentral.writeUInt16LE(0, 20)

mkdirSync(outDir, { recursive: true })
rmSync(tempZipPath, { force: true })
rmSync(zipPath, { force: true })
const zipBuffer = Buffer.concat([...localParts, ...centralParts, endOfCentral])
writeFileSync(tempZipPath, zipBuffer)
renameSync(tempZipPath, zipPath)
const sizeKb = (statSync(zipPath).size / 1024).toFixed(1)
console.log(`[zip] Created ${path.relative(rootDir, zipPath)} (${sizeKb} KB, ${files.length} files)`)
