'use strict'

const path = require('node:path')
const gigabytes = bytes => Number((bytes / 1024 ** 3).toFixed(2))

// The dashboard only samples regular files at the top level. Never walk
// subdirectories on refresh or convert an unreadable directory into zero.
async function sizeOfFiles(fs, directory) {
  try {
    const items = await fs.readdir(directory, { withFileTypes: true })
    const files = items.filter(item => item.isFile())
    if (files.length > 2000) return null
    let total = 0
    for (let offset = 0; offset < files.length; offset += 16) {
      const batch = files.slice(offset, offset + 16)
      const stats = await Promise.all(batch.map(file => fs.lstat(path.join(directory, file.name))))
      for (const info of stats) if (info.isFile()) total += info.size
    }
    return gigabytes(total)
  } catch {
    return null
  }
}

function volumeFromBytes(size, free, diskName, filesystem) {
  if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(free) || free < 0 || free > size) return null
  return {
    diskName, filesystem: filesystem || null,
    totalGb: gigabytes(size), availableGb: gigabytes(free), usedGb: gigabytes(size - free)
  }
}

async function readVolume({ platform, fs, run }, snapshot) {
  if (platform === 'win32') {
    const disk = snapshot.disk
    return volumeFromBytes(disk?.Size, disk?.FreeSpace, disk?.VolumeName || '本地磁盘 (C:)', disk?.FileSystem)
  }
  const isMac = platform === 'darwin'
  for (const root of isMac ? ['/System/Volumes/Data', '/'] : ['/']) {
    try {
      const { bsize, blocks, bavail } = await fs.statfs(root)
      const filesystem = isMac ? null : (await run('stat', ['-f', '-c', '%T', root], 1000).catch(() => '')).trim()
      const volume = volumeFromBytes(blocks * bsize, bavail * bsize, '系统盘 (' + root + ')', filesystem)
      if (volume) return volume
    } catch { /* Try the root volume if the data volume is unavailable. */ }
  }
  return null
}

function diskReader(options) {
  const { cached, fs, platform, os, windows, run } = options
  return () => cached('disk', 60000, async () => {
    const snapshot = platform === 'win32' ? await windows() : {}
    const volume = await readVolume(options, snapshot)
    const home = os.homedir()
    const appDir = platform === 'win32' ? path.join(process.env.SYSTEMDRIVE || 'C:', 'Program Files') : '/Applications'
    const dirs = [appDir, ...['Documents', 'Pictures', 'Movies', 'Music'].map(dir => path.join(home, dir))]
    const parts = volume ? await Promise.all(dirs.map(dir => sizeOfFiles(fs, dir))) : Array(5).fill(null)
    const [appGb, docsGb, picsGb, videoGb, musicGb] = parts
    const measured = parts.reduce((sum, value) => sum + (value ?? 0), 0)
    const otherGb = volume ? Number(Math.max(0, volume.usedGb - measured).toFixed(2)) : null
    let trashCount = null
    try {
      if (platform === 'win32') trashCount = snapshot.trashCount
      else if (platform === 'darwin') {
        const count = await run('osascript', ['-e', 'tell application "Finder" to count trash'], 1500)
        if (/^\d+$/.test(count.trim())) trashCount = Number(count.trim())
      } else {
        trashCount = (await fs.readdir(path.join(home, '.local', 'share', 'Trash', 'files'))).length
      }
    } catch { /* Unavailable. */ }
    const trashUsedText = Number.isInteger(trashCount) && trashCount >= 0
      ? trashCount > 0 ? trashCount + ' 个项目' : '空'
      : '不可用'
    const linked = await fs.access(path.join(home, 'Dropbox')).then(() => true, () => false)
    return {
      available: Boolean(volume),
      diskName: null, filesystem: null, totalGb: null, availableGb: null, usedGb: null,
      ...volume,
      healthPct: null, healthDesc: null, tempCelsius: null, tempDesc: null,
      categories: {
        apps: { name: '应用程序', gb: appGb, color: '#f43f5e' },
        docs: { name: '文稿', gb: docsGb, color: '#818cf8' },
        pics: { name: '图片', gb: picsGb, color: '#fbbf24' },
        video: { name: '影片', gb: videoGb, color: '#2dd4bf' },
        audio: { name: '音频', gb: musicGb, color: '#c084fc' },
        other: { name: '其他', gb: otherGb, color: '#94a3b8' }
      },
      components: {
        dropbox: { name: 'Dropbox', linked, desc: linked ? '已发现 Dropbox 文件夹。' : '未检测到 Dropbox 文件夹。' },
        trash: { name: '废纸篓', usedText: trashUsedText }
      }
    }
  })
}

module.exports = { diskReader }
