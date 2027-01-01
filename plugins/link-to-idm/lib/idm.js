'use strict'

/**
 * IDM 定位与调用。
 *
 * 只做三件事：找到 IDMan.exe、找到默认下载目录、把链接交给 IDM。
 * 全部通过命令行参数数组传参，不拼接 shell 字符串。
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')

const REG_KEY = 'HKCU\\Software\\DownloadManager'

/**
 * 观察 IDMan.exe 退出的时间窗（毫秒）。
 * IDM 已在运行时子进程会立即以 0 退出；未运行时它会常驻不退出。
 * 窗口内既未退出也未报错，即认为任务已交给 IDM。
 */
const EXIT_WINDOW_MS = 1200

/** 常见安装路径，按优先级排列 */
const FALLBACK_PATHS = [
  'C:\\Program Files (x86)\\Internet Download Manager\\IDMan.exe',
  'C:\\Program Files\\Internet Download Manager\\IDMan.exe'
]

/**
 * 查询注册表字符串值。
 * @param {string} name 值名
 * @returns {string} 值内容，失败返回空串
 */
function readRegString(name) {
  try {
    const result = spawnSync('reg', ['query', REG_KEY, '/v', name], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    })
    if (!result || result.status !== 0 || !result.stdout) return ''
    const line = result.stdout
      .split(/\r?\n/)
      .find((item) => item.trim().startsWith(name))
    if (!line) return ''
    const match = line.match(/REG_SZ\s+(.+)$/)
    return match ? match[1].trim() : ''
  } catch {
    return ''
  }
}

/**
 * 把 `reg query` 输出的 REG_NONE 十六进制串解码成路径。
 *
 * IDM 把 LocalPathW 存为 UTF-16LE 字节串，输出形如
 * `43003A005C0055007300650072007300...`，末尾带 `0000`。
 *
 * @param {string} hex 十六进制串（可含空格）
 * @returns {string} 解码后的路径，无法解码返回空串
 */
function decodeRegHexPath(hex) {
  const clean = String(hex || '').replace(/\s+/g, '')
  if (!clean || clean.length % 4 !== 0 || !/^[0-9A-Fa-f]+$/.test(clean)) return ''
  try {
    const bytes = Buffer.from(clean, 'hex')
    return bytes.toString('utf16le').replace(/\u0000+$/, '').trim()
  } catch {
    return ''
  }
}

/**
 * 查询 LocalPathW（IDM 存为 REG_NONE 的 UTF-16LE 字节串）并解码。
 * @returns {string} 下载目录，失败返回空串
 */
function readRegLocalPathW() {
  try {
    const result = spawnSync('reg', ['query', REG_KEY, '/v', 'LocalPathW'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    })
    if (!result || result.status !== 0 || !result.stdout) return ''
    const line = result.stdout
      .split(/\r?\n/)
      .find((item) => item.trim().startsWith('LocalPathW'))
    if (!line) return ''

    // 形如：LocalPathW    REG_NONE    43003A005C00...
    const match = line.match(/REG_NONE\s+([0-9A-Fa-f\s]+)$/)
    if (match) {
      return decodeRegHexPath(match[1])
    }

    // 有些版本可能退化为 REG_SZ
    const plain = line.match(/REG_SZ\s+(.+)$/)
    return plain ? plain[1].trim() : ''
  } catch {
    return ''
  }
}

/**
 * 定位 IDMan.exe。
 * @returns {{ exePath: string, source: 'registry' | 'fallback' | 'path' | 'none' }}
 */
function resolveIdmExe() {
  const fromRegistry = readRegString('ExePath')
  if (fromRegistry && fs.existsSync(fromRegistry)) {
    return { exePath: fromRegistry, source: 'registry' }
  }

  for (const candidate of FALLBACK_PATHS) {
    if (fs.existsSync(candidate)) {
      return { exePath: candidate, source: 'fallback' }
    }
  }

  try {
    const result = spawnSync('where', ['IDMan.exe'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    })
    if (result && result.status === 0 && result.stdout) {
      const first = result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[0]
      if (first && fs.existsSync(first)) {
        return { exePath: first, source: 'path' }
      }
    }
  } catch {
    // 忽略，继续走兜底
  }

  return { exePath: '', source: 'none' }
}

/**
 * 规范化目录路径：去掉末尾多余的反斜杠，但保留盘符根（如 `D:\`）。
 * @param {string} dir 目录
 * @returns {string} 规范化后的目录
 */
function normalizeDir(dir) {
  let value = String(dir || '').trim()
  if (!value) return ''
  // 统一成反斜杠
  value = value.replace(/\//g, '\\')
  // 反复去掉末尾反斜杠，除非只剩盘符根
  while (value.length > 3 && value.endsWith('\\')) {
    value = value.slice(0, -1)
  }
  return value
}

/**
 * 解析默认下载目录：注册表 → 用户 Downloads。
 * @returns {{ saveDir: string, source: 'registry' | 'default' }}
 */
function resolveDefaultSaveDir() {
  const fromRegistry = normalizeDir(readRegLocalPathW())
  if (fromRegistry) {
    return { saveDir: fromRegistry, source: 'registry' }
  }
  return { saveDir: normalizeDir(path.join(os.homedir(), 'Downloads')), source: 'default' }
}

/**
 * 把链接交给 IDM。
 *
 * 判定逻辑（依据 2026-12-03 在本机的实测）：
 *
 * 实测背景：本机 IDM 主实例早在 14:39:06 就已由用户启动并常驻。
 * 在这个前提下调用 `IDMan.exe /d <假域名> /n`，新进程 24ms spawn、178ms 以 exit 0 退出。
 * 这与「单实例程序把命令转发给常驻实例后自行退出」的行为一致。
 *
 * 因此：
 * - exit 0 = 启动器把命令交出去了，但**没有证据表明任务真的入了队列**
 *   （实测该假域名始终没出现在 IDM 队列和 UrlHistory 里，大概率是域名无法解析）；
 * - exit 非 0 = 可以确定失败（参数错误、进程起不来）；
 * - 窗口内未退出 = 进程还在跑，按已提交处理。
 *
 * 返回值语义是「已提交给 IDM 启动器」，不是「下载已开始」，所以成功时带 unverified 标记。
 *
 * @param {object} options 参数
 * @param {string} options.url 下载链接（必填）
 * @param {string} [options.saveDir] 保存目录
 * @param {string} [options.fileName] 保存文件名
 * @param {boolean} [options.queueOnly] 是否只加入队列（/a）
 * @param {string[]} [options.args] 已构造好的参数（传入则忽略上面三项）
 * @param {string} [options.exePath] 指定可执行文件（仅用于测试，正常不传）
 * @returns {Promise<{ ok: boolean, error?: string, exePath?: string, args?: string[], unverified?: boolean }>}
 */
function sendToIdm(options = {}) {
  return new Promise((resolve) => {
    const url = String(options.url || '').trim()
    if (!url) {
      resolve({ ok: false, error: '链接为空' })
      return
    }

    const resolved = String(options.exePath || '').trim()
      ? { exePath: String(options.exePath).trim(), source: 'override' }
      : resolveIdmExe()
    const { exePath, source } = resolved
    if (!exePath) {
      resolve({
        ok: false,
        error: '未找到 IDM（IDMan.exe）。请确认已安装 Internet Download Manager。',
        detail: { source }
      })
      return
    }

    let args = Array.isArray(options.args) ? options.args : null
    if (!args) {
      const { buildIdmArgs } = require('./url-parse')
      try {
        args = buildIdmArgs({
          url,
          saveDir: options.saveDir,
          fileName: options.fileName,
          queueOnly: options.queueOnly
        })
      } catch (error) {
        resolve({ ok: false, error: '构造 IDM 参数失败: ' + error.message })
        return
      }
    }

    let child
    try {
      child = spawn(exePath, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })
    } catch (error) {
      resolve({
        ok: false,
        error: '启动 IDM 失败: ' + (error && error.message ? error.message : String(error)),
        exePath,
        args
      })
      return
    }

    let settled = false
    const finish = (payload) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(payload)
    }

    // 等待窗口内没有退出：按已提交处理，但标记为未确证
    // 注意：这个定时器不能 unref，否则在空闲的事件循环里进程可能先退出、Promise 永不结算
    const timer = setTimeout(() => {
      finish({ ok: true, unverified: true, exePath, args })
    }, EXIT_WINDOW_MS)

    child.once('error', (error) => {
      const message = error && error.code === 'ENOENT'
        ? 'IDM 可执行文件不存在: ' + exePath
        : '启动 IDM 失败: ' + (error && error.message ? error.message : String(error))
      finish({ ok: false, error: message, exePath, args })
    })

    child.once('exit', (code, signal) => {
      if (code === 0) {
        // 启动器正常退出：只能说明它没崩，任务是否入队无法从此判断
        finish({ ok: true, unverified: true, exePath, args })
        return
      }
      const detail = code === null ? 'signal ' + signal : 'exit code ' + code
      finish({
        ok: false,
        error: 'IDM 退出异常（' + detail + '），任务很可能未提交',
        exePath,
        args
      })
    })

    if (typeof child.unref === 'function') {
      child.unref()
    }
  })
}

/**
 * 一次拿到环境信息，供界面展示。
 * @returns {{
 *   idmFound: boolean,
 *   exePath: string,
 *   exeSource: string,
 *   saveDir: string,
 *   saveDirSource: string
 * }}
 */
function getEnvironment() {
  const exe = resolveIdmExe()
  const dir = resolveDefaultSaveDir()
  return {
    idmFound: Boolean(exe.exePath),
    exePath: exe.exePath,
    exeSource: exe.source,
    saveDir: dir.saveDir,
    saveDirSource: dir.source
  }
}

module.exports = {
  REG_KEY,
  EXIT_WINDOW_MS,
  FALLBACK_PATHS,
  decodeRegHexPath,
  normalizeDir,
  readRegString,
  readRegLocalPathW,
  resolveIdmExe,
  resolveDefaultSaveDir,
  sendToIdm,
  getEnvironment
}
