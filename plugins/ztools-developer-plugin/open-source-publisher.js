'use strict'

/* eslint-disable @typescript-eslint/no-require-imports -- Electron 插件 preload 的 CommonJS 配套模块。 */

const { createHash, randomBytes } = require('node:crypto')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')
const { isDefaultPluginLogo, DEFAULT_PLUGIN_LOGO_MESSAGE } = require('./plugin-logo-validation')

const GITHUB_CLIENT_ID = 'Ov23liLg5G9eD70HMXay'
// 官方仓库包含 workflow 文件；从 main 衍生的完整分支推到 Fork 时 GitHub 仍会校验该权限。
const GITHUB_SCOPE = 'user repo workflow'
const GITHUB_API_ORIGIN = 'https://api.github.com'
const CENTRAL_REPOSITORY = 'ZToolsCenter/ZTools-plugins'
const CENTRAL_CLONE_URL = `https://github.com/${CENTRAL_REPOSITORY}.git`
const CONFIG_DIR = path.join(os.homedir(), '.config', 'ztools')
const CONFIG_FILE = path.join(CONFIG_DIR, 'cli-config.json')
const MAX_RESPONSE_SIZE = 4 * 1024 * 1024
const MAX_COMMAND_OUTPUT_SIZE = 16 * 1024 * 1024
const DEFAULT_COMMAND_TIMEOUT = 120000
const PLUGIN_NAME_PATTERN = /^[a-z][a-z0-9-]*[a-z0-9]$/
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/
const GIT_OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const REQUIRED_TOKEN_SCOPES = ['repo', 'workflow']
const pendingAuthorizations = new Map()
const COPY_IGNORE_DIRECTORIES = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.turbo',
  '.cache',
  'coverage',
  '.vscode',
  '.idea',
  '.parcel-cache',
])
const COPY_IGNORE_FILE_PATTERNS = [
  /^\.DS_Store$/,
  /\.log$/,
  /^\.env(\..+)?$/,
  /^npm-debug\.log.*$/,
  /^yarn-debug\.log.*$/,
  /^yarn-error\.log.*$/,
]

/**
 * 创建带状态码的请求错误，便于区分 Token 失效和普通网络错误。
 * @param {string} message 错误描述
 * @param {number} statusCode HTTP 状态码
 * @returns {Error & {statusCode:number}} 带状态码的错误
 */
function createHttpError(message, statusCode) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

/**
 * 请求 JSON 接口，并限制响应体大小和等待时间。
 * @param {string|URL} rawUrl 请求地址
 * @param {{method?:string,headers?:Record<string,string>,body?:string,timeout?:number}} options 请求参数
 * @returns {Promise<any>} 解析后的 JSON 响应
 */
function requestJson(rawUrl, options = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(rawUrl)
    const body = options.body
    const request = https.request(
      target,
      {
        method: options.method || 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'ZTools-Developer-Plugin',
          ...(body ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}),
          ...options.headers,
        },
        timeout: options.timeout || 30000,
      },
      (response) => {
        let responseBody = ''
        let responseSize = 0
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          responseSize += Buffer.byteLength(chunk)
          if (responseSize > MAX_RESPONSE_SIZE) {
            response.destroy(new Error('GitHub 响应过大'))
            return
          }
          responseBody += chunk
        })
        response.on('error', reject)
        response.on('end', () => {
          let payload = {}
          try {
            payload = responseBody ? JSON.parse(responseBody) : {}
          } catch {
            reject(new Error('GitHub 返回了无法识别的响应'))
            return
          }

          const statusCode = response.statusCode || 500
          if (statusCode < 200 || statusCode >= 300) {
            reject(
              createHttpError(
                `GitHub 请求失败（${statusCode}）：${payload?.message || responseBody || '未知错误'}`,
                statusCode,
              ),
            )
            return
          }
          resolve(payload)
        })
      },
    )
    request.on('timeout', () => request.destroy(new Error('GitHub 请求超时')))
    request.on('error', reject)
    if (body) request.write(body)
    request.end()
  })
}

/**
 * 请求 GitHub REST API。
 * @param {string} apiPath API 路径
 * @param {string} accessToken OAuth Token
 * @param {string} method HTTP 方法
 * @param {Record<string,unknown>|undefined} body 可选 JSON 请求体
 * @returns {Promise<any>} GitHub JSON 响应
 */
function githubRequest(apiPath, accessToken, method = 'GET', body) {
  const serializedBody = body ? JSON.stringify(body) : undefined
  return requestJson(new URL(apiPath, GITHUB_API_ORIGIN), {
    method,
    body: serializedBody,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(serializedBody ? { 'Content-Type': 'application/json' } : {}),
    },
  })
}

/**
 * 收紧与 CLI 共用配置的目录和文件权限。Windows 的 mode 不能表达同等 ACL，保留系统默认权限。
 * @param {string} configFile 配置文件路径
 * @param {boolean} createDirectory 是否创建配置目录
 * @returns {void} 无返回值
 */
function secureConfigPath(configFile, createDirectory) {
  const configDirectory = path.dirname(configFile)
  if (createDirectory) fs.mkdirSync(configDirectory, { recursive: true, mode: 0o700 })
  if (process.platform === 'win32') return
  if (fs.existsSync(configDirectory)) fs.chmodSync(configDirectory, 0o700)
  if (fs.existsSync(configFile)) fs.chmodSync(configFile, 0o600)
}

/**
 * 读取与 CLI 共用的本地配置。
 * @param {string} configFile 配置文件路径
 * @returns {Record<string,any>} 配置内容，文件损坏时回退为空对象
 */
function readConfig(configFile = CONFIG_FILE) {
  try {
    secureConfigPath(configFile, false)
    return JSON.parse(fs.readFileSync(configFile, 'utf8'))
  } catch {
    return {}
  }
}

/**
 * 原子写入与 CLI 共用的本地配置，并限制为当前用户可读写。
 * @param {Record<string,any>} config 完整配置对象
 * @param {string} configFile 配置文件路径
 * @returns {void} 无返回值
 */
function writeConfig(config, configFile = CONFIG_FILE) {
  secureConfigPath(configFile, true)
  const temporaryFile = `${configFile}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(temporaryFile, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
    fs.renameSync(temporaryFile, configFile)
    secureConfigPath(configFile, false)
  } catch (error) {
    try {
      fs.rmSync(temporaryFile, { force: true })
    } catch {
      // 保留原始写入异常。
    }
    throw error
  }
}

/**
 * 判断缓存 Token 是否包含发布官方仓库所需权限。
 * @param {unknown} rawScopes GitHub 返回或本地保存的 scope
 * @returns {boolean} 是否具备 repo 和 workflow 权限
 */
function hasRequiredTokenScopes(rawScopes) {
  const scopes = new Set(
    String(rawScopes || '')
      .split(/[\s,]+/)
      .map((scope) => scope.trim())
      .filter(Boolean),
  )
  return REQUIRED_TOKEN_SCOPES.every((scope) => scopes.has(scope))
}

/**
 * 保存 GitHub Token，保持 CLI 配置中的其他字段不变。
 * @param {{access_token:string,token_type?:string,scope?:string}} token GitHub Token 响应
 * @returns {void} 无返回值
 */
function saveAccessToken(token) {
  const config = readConfig()
  config.github = {
    access_token: token.access_token,
    token_type: token.token_type || 'bearer',
    scope: token.scope || GITHUB_SCOPE,
    created_at: Date.now(),
  }
  writeConfig(config)
}

/**
 * 清除失效或权限不足的 Token，保持 CLI 配置中的其他字段不变。
 * @returns {void} 无返回值
 */
function clearAccessToken() {
  const config = readConfig()
  delete config.github
  writeConfig(config)
}

/**
 * 等待指定毫秒数，用于遵循 GitHub Device Flow 轮询间隔。
 * @param {number} duration 等待时长
 * @returns {Promise<void>} 等待完成后结束的 Promise
 */
function delay(duration) {
  return new Promise((resolve) => setTimeout(resolve, duration))
}

/**
 * 验证缓存 Token 并返回当前 GitHub 用户。
 * @returns {Promise<{token:string,user:any}|null>} 有效授权，未授权时返回 null
 */
async function readAuthenticatedUser() {
  const github = readConfig().github
  if (
    typeof github?.access_token !== 'string' ||
    !github.access_token ||
    !hasRequiredTokenScopes(github.scope)
  ) {
    if (github?.access_token) clearAccessToken()
    return null
  }

  try {
    const user = await githubRequest('/user', github.access_token)
    return { token: github.access_token, user }
  } catch (error) {
    if (error?.statusCode === 401) {
      clearAccessToken()
      return null
    }
    throw error
  }
}

/**
 * 检查缓存授权；没有有效授权时创建 GitHub Device Flow 会话。
 * @returns {Promise<{status:'authenticated',user:any}|{status:'authorization_required',sessionId:string,userCode:string,verificationUri:string,expiresAt:number,interval:number}>} 授权状态
 */
async function beginGitHubAuthorization() {
  const authenticated = await readAuthenticatedUser()
  if (authenticated) return { status: 'authenticated', user: authenticated.user }

  const body = new URLSearchParams({
    client_id: GITHUB_CLIENT_ID,
    scope: GITHUB_SCOPE,
  }).toString()
  const response = await requestJson('https://github.com/login/device/code', {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  })
  if (!response?.device_code || !response?.user_code || !response?.verification_uri) {
    throw new Error(response?.error_description || '获取 GitHub 授权码失败')
  }

  const sessionId = randomBytes(18).toString('hex')
  const session = {
    deviceCode: response.device_code,
    expiresAt: Date.now() + Number(response.expires_in || 900) * 1000,
    interval: Math.max(Number(response.interval || 5), 5) * 1000,
    cancelled: false,
  }
  pendingAuthorizations.set(sessionId, session)
  return {
    status: 'authorization_required',
    sessionId,
    userCode: response.user_code,
    verificationUri: response.verification_uri,
    expiresAt: session.expiresAt,
    interval: session.interval,
  }
}

/**
 * 等待用户完成 GitHub Device Flow，并保存获得的 Token。
 * @param {{sessionId:string}} input 待完成的授权会话
 * @returns {Promise<{status:'authenticated',user:any}>} 已授权用户
 */
async function waitForGitHubAuthorization(input) {
  const session = pendingAuthorizations.get(input?.sessionId)
  if (!session) throw new Error('GitHub 授权会话不存在或已过期')

  try {
    while (Date.now() < session.expiresAt) {
      await delay(session.interval)
      if (session.cancelled) throw new Error('已取消 GitHub 授权')

      const body = new URLSearchParams({
        client_id: GITHUB_CLIENT_ID,
        device_code: session.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }).toString()
      const response = await requestJson('https://github.com/login/oauth/access_token', {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      })
      if (session.cancelled) throw new Error('已取消 GitHub 授权')
      if (response?.access_token) {
        if (!hasRequiredTokenScopes(response.scope)) {
          throw new Error('GitHub 授权缺少 repo 或 workflow 权限，请重新授权')
        }
        saveAccessToken(response)
        const authenticated = await readAuthenticatedUser()
        if (!authenticated) throw new Error('GitHub Token 验证失败')
        return { status: 'authenticated', user: authenticated.user }
      }
      if (response?.error === 'authorization_pending') continue
      if (response?.error === 'slow_down') {
        session.interval += 5000
        continue
      }
      if (response?.error === 'expired_token') throw new Error('GitHub 授权码已过期，请重试')
      if (response?.error === 'access_denied') throw new Error('GitHub 授权已取消')
      throw new Error(response?.error_description || 'GitHub 授权失败')
    }
    throw new Error('GitHub 授权码已过期，请重试')
  } finally {
    pendingAuthorizations.delete(input.sessionId)
  }
}

/**
 * 取消仍在轮询中的 GitHub 授权。
 * @param {{sessionId:string}} input 待取消的授权会话
 * @returns {void} 无返回值
 */
function cancelGitHubAuthorization(input) {
  const sessionId = input?.sessionId
  const session = pendingAuthorizations.get(sessionId)
  if (!session) return
  session.cancelled = true
  pendingAuthorizations.delete(sessionId)
}

/**
 * 以参数数组执行命令，避免通过 shell 拼接用户输入。
 * @param {string} command 可执行程序
 * @param {string[]} args 参数数组
 * @param {{cwd?:string,env?:NodeJS.ProcessEnv,acceptedExitCodes?:number[],trimOutput?:boolean,timeout?:number,stdoutFd?:number}} options 执行选项
 * @returns {Promise<{stdout:string,stderr:string,exitCode:number}>} 命令结果
 */
function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const captureStdout = !Number.isInteger(options.stdoutFd)
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env || process.env,
      windowsHide: true,
      stdio: ['ignore', captureStdout ? 'pipe' : options.stdoutFd, 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let outputTooLarge = false
    let settled = false
    const timeout =
      Number.isFinite(options.timeout) && options.timeout > 0
        ? options.timeout
        : DEFAULT_COMMAND_TIMEOUT
    const commandTimeout = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      reject(new Error(`${command} 执行超时（${Math.ceil(timeout / 1000)} 秒）`))
    }, timeout)
    commandTimeout.unref?.()

    const settleWithError = (error) => {
      if (settled) return
      settled = true
      clearTimeout(commandTimeout)
      reject(error)
    }

    child.stdout?.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      stdout += chunk
      if (Buffer.byteLength(stdout) > MAX_COMMAND_OUTPUT_SIZE) {
        outputTooLarge = true
        child.kill()
      }
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
      if (Buffer.byteLength(stderr) > MAX_COMMAND_OUTPUT_SIZE) {
        outputTooLarge = true
        child.kill()
      }
    })
    child.on('error', (error) =>
      settleWithError(new Error(`无法执行 ${command}：${error.message}`)),
    )
    child.on('close', (exitCode) => {
      if (settled) return
      settled = true
      clearTimeout(commandTimeout)
      if (outputTooLarge) {
        reject(new Error(`${command} 输出过大，已终止执行`))
        return
      }
      const code = exitCode ?? 1
      const acceptedExitCodes = options.acceptedExitCodes || [0]
      if (!acceptedExitCodes.includes(code)) {
        reject(new Error((stderr || stdout || `${command} 执行失败`).trim()))
        return
      }
      resolve({
        stdout: options.trimOutput === false ? stdout : stdout.trim(),
        stderr: options.trimOutput === false ? stderr : stderr.trim(),
        exitCode: code,
      })
    })
  })
}

/**
 * 执行 Git 命令。
 * @param {string[]} args Git 参数
 * @param {{cwd:string,env?:NodeJS.ProcessEnv,acceptedExitCodes?:number[],trimOutput?:boolean,timeout?:number,stdoutFd?:number}} options 执行选项
 * @returns {Promise<{stdout:string,stderr:string,exitCode:number}>} Git 命令结果
 */
function runGit(args, options) {
  return runCommand('git', args, options)
}

/**
 * 将路径转换为 Git 使用的斜杠形式。
 * @param {string} value 本地相对路径
 * @returns {string} Git 路径
 */
function toGitPath(value) {
  return value.split(path.sep).join('/')
}

/**
 * 判断目标是否位于根目录内。
 * @param {string} root 根目录
 * @param {string} target 目标路径
 * @returns {boolean} 是否位于根目录内
 */
function isPathInside(root, target) {
  const relative = path.relative(root, target)
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  )
}

/**
 * 按开发项目常见布局找到包含源码的发布目录。
 * @param {string} pluginPath 宿主登记的插件运行目录
 * @param {string} configPath plugin.json 路径
 * @returns {Promise<string>} 应提交到开源仓库的源码目录
 */
async function resolveSourceDirectory(pluginPath, configPath) {
  const runtimeDirectory = await fs.promises.realpath(pluginPath)
  const resolvedConfigPath = await fs.promises.realpath(configPath)
  if (!isPathInside(runtimeDirectory, resolvedConfigPath)) {
    throw new Error('plugin.json 不在当前插件目录内')
  }

  const runtimeName = path.basename(runtimeDirectory).toLowerCase()
  const parentDirectory = path.dirname(runtimeDirectory)
  const configRelativePath = path.relative(runtimeDirectory, resolvedConfigPath)
  const isRecognizedRuntimeLayout =
    configRelativePath === 'plugin.json' &&
    (runtimeName === 'public' || runtimeName === 'src-ztools')
  if (isRecognizedRuntimeLayout && fs.existsSync(path.join(parentDirectory, 'package.json'))) {
    return parentDirectory
  }
  return runtimeDirectory
}

/**
 * 解析并验证本地插件 Git 项目，所有发布内容均以 HEAD 为准。
 * @param {{projectPath:string,configPath:string,expectedPluginName:string,commitSha?:string}} input 项目信息
 * @returns {Promise<{gitRoot:string,sourceDirectory:string,sourceGitPath:string,configGitPath:string,commitSha:string,pluginConfig:any,commitSubjects:string[],changelog:string|null,trackedFileCount:number}>} 发布上下文
 */
async function resolveProjectContext(input) {
  if (!input?.projectPath || !input?.configPath) throw new Error('插件项目未绑定有效路径')
  if (!PLUGIN_NAME_PATTERN.test(input.expectedPluginName || ''))
    throw new Error('插件 ID 格式不正确')

  const sourceDirectory = await resolveSourceDirectory(input.projectPath, input.configPath)
  let gitRoot
  try {
    gitRoot = (await runGit(['rev-parse', '--show-toplevel'], { cwd: sourceDirectory })).stdout
  } catch {
    throw new Error('当前插件项目不是 Git 仓库，请先初始化并提交代码')
  }
  gitRoot = await fs.promises.realpath(gitRoot)
  if (!isPathInside(gitRoot, sourceDirectory)) throw new Error('无法确定插件在 Git 仓库中的位置')

  const resolvedConfigPath = await fs.promises.realpath(input.configPath)
  if (!isPathInside(sourceDirectory, resolvedConfigPath)) {
    throw new Error('plugin.json 不在待发布源码目录内')
  }
  const sourceGitPath = toGitPath(path.relative(gitRoot, sourceDirectory)) || '.'
  const configGitPath = toGitPath(path.relative(gitRoot, resolvedConfigPath))

  let headCommitSha
  try {
    headCommitSha = (await runGit(['rev-parse', 'HEAD'], { cwd: gitRoot })).stdout
  } catch {
    throw new Error('当前 Git 仓库没有提交记录，请至少提交一次代码')
  }

  const requestedCommitSha = input.commitSha
  if (requestedCommitSha !== undefined && !GIT_OBJECT_ID_PATTERN.test(requestedCommitSha)) {
    throw new Error('发布上下文缺少有效的 Git commit SHA')
  }
  const commitSha = requestedCommitSha || headCommitSha
  if (requestedCommitSha) {
    try {
      await runGit(['cat-file', '-e', `${commitSha}^{commit}`], { cwd: gitRoot })
    } catch {
      throw new Error('点击发布时锁定的 Git 提交已不存在，请重新发布')
    }
  } else {
    const dirty = await runGit(
      ['status', '--porcelain', '--untracked-files=all', '--', `:(literal)${sourceGitPath}`],
      { cwd: gitRoot },
    )
    if (dirty.stdout) throw new Error('插件项目存在未提交改动，请提交后再发布')
  }

  let pluginConfig
  try {
    const content = (await runGit(['show', `${commitSha}:${configGitPath}`], { cwd: gitRoot }))
      .stdout
    pluginConfig = JSON.parse(content)
  } catch {
    throw new Error('无法从锁定的 Git 提交读取 plugin.json')
  }
  if (pluginConfig?.name !== input.expectedPluginName) {
    throw new Error(`plugin.json 的 name 必须为 ${input.expectedPluginName}`)
  }
  if (!pluginConfig.title) throw new Error('plugin.json 缺少 title 字段')
  if (!VERSION_PATTERN.test(pluginConfig.version || '')) {
    throw new Error('plugin.json 版本号必须为 major.minor.patch 格式')
  }

  const trackedManifest = await readPluginTreeManifest(gitRoot, commitSha, sourceGitPath)
  const changelog = await readChangelogSectionAtCommit(
    {
      gitRoot,
      sourceGitPath,
      commitSha,
      pluginConfig,
    },
    trackedManifest,
  )
  if (!changelog) {
    throw new Error(
      `CHANGELOG.md 缺少版本 ${pluginConfig.version} 的有效更新日志，请手动编辑后再提交`,
    )
  }
  const logoEntry = [...trackedManifest.entries()].find(([relativePath]) =>
    /(^|\/)logo\.(png|jpe?g|webp|svg)$/i.test(relativePath),
  )
  if (logoEntry) {
    const logoPath = path.join(sourceDirectory, ...logoEntry[0].split('/'))
    if (isDefaultPluginLogo(await fs.promises.readFile(logoPath))) {
      throw new Error(DEFAULT_PLUGIN_LOGO_MESSAGE)
    }
  }

  const publishBase = await resolveTrustedLastPublishCommit({
    gitRoot,
    sourceGitPath,
    configGitPath,
    commitSha,
    pluginConfig,
  })
  const logArgs = ['log', '--reverse', '--pretty=format:%s']
  logArgs.push(publishBase ? `${publishBase}..${commitSha}` : commitSha)
  if (sourceGitPath !== '.') logArgs.push('--', `:(literal)${sourceGitPath}`)
  const commitSubjects = (await runGit(logArgs, { cwd: gitRoot })).stdout
    .split('\n')
    .map((subject) => subject.trim())
    .filter(Boolean)

  return {
    gitRoot,
    sourceDirectory,
    sourceGitPath,
    configGitPath,
    commitSha,
    pluginConfig,
    commitSubjects,
    changelog,
    trackedFileCount: trackedManifest.size,
  }
}

/**
 * 判断仓库是否属于官方插件仓库的 Fork 网络。
 * @param {any} repository GitHub 仓库响应
 * @returns {boolean} 是否是官方仓库的直接或间接 Fork
 */
function isCentralRepositoryFork(repository) {
  if (!repository?.fork) return false
  return [repository.parent?.full_name, repository.source?.full_name].includes(CENTRAL_REPOSITORY)
}

/**
 * 查询用户 Fork；同名仓库不是官方仓库的 Fork 时拒绝覆盖。
 * @param {string} username GitHub 用户名
 * @param {string} accessToken OAuth Token
 * @returns {Promise<any|null>} Fork 仓库，不存在时返回 null
 */
async function findFork(username, accessToken) {
  try {
    const repository = await githubRequest(
      `/repos/${encodeURIComponent(username)}/ZTools-plugins`,
      accessToken,
    )
    if (!isCentralRepositoryFork(repository)) {
      throw new Error(
        `GitHub 账号 ${username} 下已存在同名仓库，但它不是 ${CENTRAL_REPOSITORY} 的 Fork`,
      )
    }
    return repository
  } catch (error) {
    if (error?.statusCode === 404) return null
    throw error
  }
}

/**
 * 确保当前用户拥有官方插件仓库的 Fork。
 * @param {string} username GitHub 用户名
 * @param {string} accessToken OAuth Token
 * @returns {Promise<any>} Fork 仓库
 */
async function ensureFork(username, accessToken) {
  const existing = await findFork(username, accessToken)
  if (existing) return existing

  await githubRequest(`/repos/${CENTRAL_REPOSITORY}/forks`, accessToken, 'POST', {})
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await delay(2000)
    const fork = await findFork(username, accessToken)
    if (fork) return fork
  }
  throw new Error('GitHub Fork 创建超时，请稍后重试')
}

/**
 * 判断官方仓库是否已经包含指定插件。
 * @param {string} pluginName 插件 ID
 * @param {string} accessToken OAuth Token
 * @returns {Promise<boolean>} 是否属于更新发布
 */
async function pluginExistsUpstream(pluginName, accessToken) {
  try {
    await githubRequest(
      `/repos/${CENTRAL_REPOSITORY}/contents/plugins/${encodeURIComponent(pluginName)}`,
      accessToken,
    )
    return true
  } catch (error) {
    if (error?.statusCode === 404) return false
    throw error
  }
}

/**
 * 生成仅通过环境变量传入 GitHub 凭据的 Git 配置。
 * @param {string} accessToken OAuth Token
 * @returns {NodeJS.ProcessEnv} Git 子进程环境
 */
function createAuthenticatedGitEnvironment(accessToken) {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${accessToken}`).toString('base64')}`,
  }
}

/**
 * 判断 Git 路径是否应按 CLI 规则排除。
 * @param {string} relativePath 相对源码根目录的 Git 路径
 * @returns {boolean} 是否排除
 */
function shouldIgnoreTrackedPath(relativePath) {
  const segments = relativePath.split('/')
  if (segments.slice(0, -1).some((segment) => COPY_IGNORE_DIRECTORIES.has(segment))) return true
  const fileName = segments.at(-1) || ''
  return COPY_IGNORE_FILE_PATTERNS.some((pattern) => pattern.test(fileName))
}

/**
 * 读取指定提交下的插件文件树，并转换为与来源目录无关的清单。
 * @param {string} gitRoot Git 仓库根目录
 * @param {string} revision Git commit 或 ref
 * @param {string} sourceGitPath 插件在仓库内的目录
 * @returns {Promise<Map<string,{mode:string,objectId:string,gitRoot:string}>>} 相对路径到文件模式与 blob 信息的映射
 */
async function readPluginTreeManifest(gitRoot, revision, sourceGitPath) {
  const listArguments = ['ls-tree', '-r', '-z', '--full-tree', revision]
  if (sourceGitPath !== '.') {
    listArguments.push('--', `:(literal)${sourceGitPath}`)
  }
  const listed = await runGit(listArguments, { cwd: gitRoot, trimOutput: false })
  const manifest = new Map()

  for (const rawEntry of listed.stdout.split('\0').filter(Boolean)) {
    const pathSeparatorIndex = rawEntry.indexOf('\t')
    if (pathSeparatorIndex < 0) throw new Error('无法解析 Git 文件树')
    const [mode, objectType, objectId] = rawEntry.slice(0, pathSeparatorIndex).split(' ')
    const gitFilePath = rawEntry.slice(pathSeparatorIndex + 1)
    if (!mode || !objectType || !GIT_OBJECT_ID_PATTERN.test(objectId || '')) {
      throw new Error('无法解析 Git 文件树')
    }

    const relativePath =
      sourceGitPath === '.' ? gitFilePath : path.posix.relative(sourceGitPath, gitFilePath)
    if (!relativePath || relativePath.startsWith('../') || shouldIgnoreTrackedPath(relativePath)) {
      continue
    }
    if (objectType === 'commit') throw new Error(`暂不支持发布 Git 子模块：${relativePath}`)
    if (objectType !== 'blob') throw new Error(`不支持的 Git 对象类型：${objectType}`)
    manifest.set(relativePath, { mode, objectId, gitRoot })
  }
  return manifest
}

/**
 * 返回 Markdown ATX 标题级别，不是标题时返回 0。
 * @param {string} line Markdown 行
 * @returns {number} 标题级别
 */
function changelogHeadingLevel(line) {
  const matched = line.match(/^(#{1,6})\s+/)
  return matched ? matched[1].length : 0
}

/**
 * 判断 changelog 标题是否包含独立的当前版本号。
 * @param {string} line Markdown 标题
 * @param {string} version 插件版本
 * @returns {boolean} 是否匹配
 */
function changelogHeadingMatchesVersion(line, version) {
  const heading = line.replace(/^#{1,6}\s+/, '')
  const escapedVersion = version.replace(/[.+*?^$()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^\\d])v?\\[?${escapedVersion}\\]?(?![\\d])`, 'i').test(heading)
}

/**
 * 从锁定提交的源码根目录读取当前版本 CHANGELOG.md 章节。
 * @param {{gitRoot:string,sourceGitPath:string,commitSha:string,pluginConfig:any}} project 项目上下文
 * @param {Map<string,{mode:string,objectId:string,gitRoot:string}>|undefined} knownManifest 已读取的文件树
 * @returns {Promise<string|null>} 当前版本章节正文
 */
async function readChangelogSectionAtCommit(project, knownManifest) {
  const manifest =
    knownManifest ||
    (await readPluginTreeManifest(project.gitRoot, project.commitSha, project.sourceGitPath))
  const changelogEntry = [...manifest.entries()].find(([relativePath]) =>
    /^changelog\.md$/i.test(relativePath),
  )
  if (!changelogEntry) return null

  const content = (
    await runGit(['cat-file', 'blob', changelogEntry[1].objectId], {
      cwd: project.gitRoot,
      trimOutput: false,
    })
  ).stdout
  const lines = content.split(/\r?\n/)
  let startIndex = -1
  let startLevel = 0
  for (let index = 0; index < lines.length; index += 1) {
    const level = changelogHeadingLevel(lines[index])
    if (level > 0 && changelogHeadingMatchesVersion(lines[index], project.pluginConfig.version)) {
      startIndex = index
      startLevel = level
      break
    }
  }
  if (startIndex < 0) return null

  let endIndex = lines.length
  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const level = changelogHeadingLevel(lines[index])
    if (level > 0 && level <= startLevel) {
      endIndex = index
      break
    }
  }
  const section = lines
    .slice(startIndex + 1, endIndex)
    .join('\n')
    .trim()
  return section || null
}

/**
 * 计算 Git blob 的算法无关内容摘要，用于 SHA-1 与 SHA-256 仓库之间比较。
 * @param {string} gitRoot Git 仓库根目录
 * @param {string} objectId blob ID
 * @returns {Promise<string>} blob 内容的 SHA-256 摘要
 */
function digestGitBlob(gitRoot, objectId) {
  if (!GIT_OBJECT_ID_PATTERN.test(objectId || '')) {
    return Promise.reject(new Error('无法计算无效 Git blob 的摘要'))
  }

  return new Promise((resolve, reject) => {
    const child = spawn('git', ['cat-file', 'blob', objectId], {
      cwd: gitRoot,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const hash = createHash('sha256')
    let stderr = ''
    let settled = false
    const commandTimeout = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      reject(new Error(`git 执行超时（${Math.ceil(DEFAULT_COMMAND_TIMEOUT / 1000)} 秒）`))
    }, DEFAULT_COMMAND_TIMEOUT)
    commandTimeout.unref?.()

    const settleWithError = (error) => {
      if (settled) return
      settled = true
      clearTimeout(commandTimeout)
      child.kill()
      reject(error)
    }

    child.stdout.on('data', (chunk) => hash.update(chunk))
    child.stdout.on('error', (error) =>
      settleWithError(new Error(`读取 Git blob 失败：${error.message}`)),
    )
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      stderr += chunk
      if (Buffer.byteLength(stderr) > MAX_COMMAND_OUTPUT_SIZE) {
        settleWithError(new Error('git 输出过大，已终止执行'))
      }
    })
    child.on('error', (error) => settleWithError(new Error(`无法执行 git：${error.message}`)))
    child.on('close', (exitCode) => {
      if (settled) return
      settled = true
      clearTimeout(commandTimeout)
      if (exitCode !== 0) {
        reject(new Error((stderr || '读取 Git blob 失败').trim()))
        return
      }
      resolve(hash.digest('hex'))
    })
  })
}

/**
 * 比较两份插件文件树清单。
 * @param {Map<string,{mode:string,objectId:string,gitRoot:string}>} left 左侧清单
 * @param {Map<string,{mode:string,objectId:string,gitRoot:string}>} right 右侧清单
 * @returns {Promise<boolean>} 内容、路径和文件模式是否完全一致
 */
async function pluginTreeManifestsEqual(left, right) {
  if (left.size !== right.size) return false
  const digestCache = new Map()
  const getDigest = (entry) => {
    const cacheKey = `${entry.gitRoot}\0${entry.objectId}`
    let digest = digestCache.get(cacheKey)
    if (!digest) {
      digest = digestGitBlob(entry.gitRoot, entry.objectId)
      digestCache.set(cacheKey, digest)
    }
    return digest
  }

  for (const [relativePath, leftEntry] of left) {
    const rightEntry = right.get(relativePath)
    if (!rightEntry || leftEntry.mode !== rightEntry.mode) return false
    if (leftEntry.objectId === rightEntry.objectId) continue
    if (leftEntry.objectId.length === rightEntry.objectId.length) return false
    const [leftDigest, rightDigest] = await Promise.all([
      getDigest(leftEntry),
      getDigest(rightEntry),
    ])
    if (leftDigest !== rightDigest) return false
  }
  return true
}

/**
 * 找到可信的上次发布提交。标记必须属于当前插件且仍是待发布提交的祖先。
 * 旧全局标记只兼容源码位于仓库根目录的单插件项目，避免 monorepo 串用基线。
 * @param {{gitRoot:string,sourceGitPath:string,configGitPath:string,commitSha:string,pluginConfig:any}} project 项目上下文
 * @returns {Promise<string|null>} 可信提交，不可信或不存在时返回 null
 */
async function resolveTrustedLastPublishCommit(project) {
  const pluginName = project.pluginConfig?.name
  if (!PLUGIN_NAME_PATTERN.test(pluginName || '')) return null
  // 不能使用 ztools-last-publish/<name>，它会与已有的同名全局 ref 发生目录冲突。
  const scopedTag = `ztools-last-publish-plugin/${pluginName}`
  const candidates =
    project.sourceGitPath === '.' ? ['ztools-last-publish', scopedTag] : [scopedTag]

  let publishBase = null
  for (const tagName of candidates) {
    try {
      const resolved = (
        await runGit(['rev-parse', '--verify', `${tagName}^{commit}`], {
          cwd: project.gitRoot,
        })
      ).stdout
      if (!GIT_OBJECT_ID_PATTERN.test(resolved)) return null
      publishBase = resolved
      break
    } catch {
      // 兼容尚未迁移到插件级 Tag 的单插件项目。
    }
  }
  if (!publishBase) return null

  const ancestry = await runGit(['merge-base', '--is-ancestor', publishBase, project.commitSha], {
    cwd: project.gitRoot,
    acceptedExitCodes: [0, 1],
  })
  if (ancestry.exitCode !== 0) return null

  try {
    const taggedConfig = JSON.parse(
      (
        await runGit(['show', `${publishBase}:${project.configGitPath}`], {
          cwd: project.gitRoot,
        })
      ).stdout,
    )
    if (taggedConfig?.name !== project.pluginConfig?.name) return null
  } catch {
    return null
  }
  return publishBase
}

/**
 * 判断指定提交是否仍包含当前插件身份，防止把插件创建前的空目录当作发布基线。
 * @param {{gitRoot:string,configGitPath:string,pluginConfig:any}} project 项目上下文
 * @param {string} revision 待检查提交
 * @returns {Promise<boolean>} plugin.json 是否属于当前插件
 */
async function revisionContainsCurrentPlugin(project, revision) {
  try {
    const config = JSON.parse(
      (
        await runGit(['show', `${revision}:${project.configGitPath}`], {
          cwd: project.gitRoot,
        })
      ).stdout,
    )
    return config?.name === project.pluginConfig?.name
  } catch {
    return false
  }
}

/**
 * 判断远端插件树是否等于锁定提交历史中某个可证明属于当前插件的祖先快照。
 * @param {{gitRoot:string,sourceGitPath:string,configGitPath:string,commitSha:string,pluginConfig:any}} project 项目上下文
 * @param {Map<string,{mode:string,objectId:string,gitRoot:string}>} remoteManifest 远端插件树
 * @returns {Promise<boolean>} 是否能在本地历史中证明远端快照已同步
 */
async function remoteTreeMatchesLocalAncestor(project, remoteManifest) {
  const revisionArguments = ['rev-list', project.commitSha]
  if (project.sourceGitPath !== '.') {
    revisionArguments.push('--', `:(literal)${project.sourceGitPath}`)
  }
  const revisions = (await runGit(revisionArguments, { cwd: project.gitRoot })).stdout
    .split('\n')
    .filter((revision) => GIT_OBJECT_ID_PATTERN.test(revision))

  // 当前提交已由调用方比较，只检查更早的祖先状态。
  for (const revision of revisions.slice(1)) {
    if (!(await revisionContainsCurrentPlugin(project, revision))) continue
    const localManifest = await readPluginTreeManifest(
      project.gitRoot,
      revision,
      project.sourceGitPath,
    )
    if (await pluginTreeManifestsEqual(remoteManifest, localManifest)) return true
  }
  return false
}

/**
 * 校验远端发布分支上的修改已经同步回本地，避免整目录镜像静默覆盖贡献。
 * @param {{gitRoot:string,sourceGitPath:string,configGitPath:string,commitSha:string,pluginConfig:any}} project 项目上下文
 * @param {string} repositoryDirectory 临时官方仓库目录
 * @param {string} remoteRevision 已拉取的 fork 分支 ref
 * @param {string} targetGitPath fork 仓库内的插件目录
 * @returns {Promise<void>} 校验通过后结束
 */
async function validateReusablePullRequestBranch(
  project,
  repositoryDirectory,
  remoteRevision,
  targetGitPath,
) {
  const remoteManifest = await readPluginTreeManifest(
    repositoryDirectory,
    remoteRevision,
    targetGitPath,
  )
  const currentManifest = await readPluginTreeManifest(
    project.gitRoot,
    project.commitSha,
    project.sourceGitPath,
  )
  if (await pluginTreeManifestsEqual(remoteManifest, currentManifest)) return

  const publishBase = await resolveTrustedLastPublishCommit(project)
  if (publishBase) {
    const publishedManifest = await readPluginTreeManifest(
      project.gitRoot,
      publishBase,
      project.sourceGitPath,
    )
    if (await pluginTreeManifestsEqual(remoteManifest, publishedManifest)) return

    // pull-contributions 的临时快照会作为 merge 的第二父提交保留在历史中。
    const revisions = (
      await runGit(['rev-list', `${publishBase}..${project.commitSha}`], {
        cwd: project.gitRoot,
      })
    ).stdout
      .split('\n')
      .filter((revision) => GIT_OBJECT_ID_PATTERN.test(revision))
    for (const revision of revisions) {
      const localManifest = await readPluginTreeManifest(
        project.gitRoot,
        revision,
        project.sourceGitPath,
      )
      if (await pluginTreeManifestsEqual(remoteManifest, localManifest)) return
    }

    throw new Error(
      '远端发布分支包含尚未同步到本地的协作修改。为避免覆盖这些内容，请先把远端分支中的插件改动同步到本地项目，检查并提交合并结果后再发布。',
    )
  }

  if (await remoteTreeMatchesLocalAncestor(project, remoteManifest)) return

  throw new Error(
    '无法安全更新远端发布分支：本地缺少可信的 ztools-last-publish 标记，且无法证明远端内容属于当前提交的本地历史。请把远端分支中的插件改动同步到本地；确认无需保留时请在 GitHub 删除该分支后重新发布。',
  )
}

/**
 * 根据 open PR 与远端分支状态确定检出策略。
 * @param {boolean} hasOpenPullRequest 是否存在 open PR
 * @param {{exitCode:number,stdout:string}} remoteBranch ls-remote 结果
 * @returns {{remoteBranchExists:boolean,remoteBranchSha:string,reuseRemoteBranch:boolean}} 分支策略
 */
function resolveForkBranchStrategy(hasOpenPullRequest, remoteBranch) {
  const remoteBranchExists = remoteBranch.exitCode === 0
  const remoteBranchSha = remoteBranch.stdout.split(/\s+/)[0] || ''
  if (hasOpenPullRequest && !remoteBranchExists) {
    throw new Error('现有 Pull Request 的远端分支不存在，请关闭该 Pull Request 后重新发布')
  }
  if (remoteBranchExists && !GIT_OBJECT_ID_PATTERN.test(remoteBranchSha)) {
    throw new Error('无法确认发布分支的远端版本，请稍后重试')
  }
  return {
    remoteBranchExists,
    remoteBranchSha,
    reuseRemoteBranch: remoteBranchExists,
  }
}

/**
 * 将 Git blob 直接写入目标文件，避免二进制内容经过字符串转换。
 * @param {string} gitRoot Git 仓库根目录
 * @param {string} objectId blob 对象 ID
 * @param {string} targetPath 目标文件
 * @param {number} mode 文件权限
 * @returns {Promise<void>} 写入完成后结束
 */
async function writeGitBlobToFile(gitRoot, objectId, targetPath, mode) {
  const temporaryPath = `${targetPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  let fileHandle
  try {
    fileHandle = await fs.promises.open(temporaryPath, 'wx', 0o600)
    await runGit(['cat-file', 'blob', objectId], {
      cwd: gitRoot,
      stdoutFd: fileHandle.fd,
    })
    await fileHandle.sync()
    await fileHandle.close()
    fileHandle = null
    await fs.promises.rename(temporaryPath, targetPath)
    await fs.promises.chmod(targetPath, mode)
  } catch (error) {
    if (fileHandle) await fileHandle.close().catch(() => undefined)
    await fs.promises.rm(temporaryPath, { force: true }).catch(() => undefined)
    throw error
  }
}

/**
 * 将解析时锁定的 Git commit 镜像到官方仓库插件目录。
 * @param {{gitRoot:string,sourceGitPath:string,commitSha:string}} project 项目上下文
 * @param {string} targetDirectory 目标插件目录
 * @returns {Promise<void>} 复制完成后结束的 Promise
 */
async function copyTrackedPluginFiles(project, targetDirectory) {
  if (!GIT_OBJECT_ID_PATTERN.test(project.commitSha || '')) {
    throw new Error('发布上下文缺少固定的 Git commit SHA')
  }

  const manifest = await readPluginTreeManifest(
    project.gitRoot,
    project.commitSha,
    project.sourceGitPath,
  )
  await fs.promises.rm(targetDirectory, { recursive: true, force: true })
  await fs.promises.mkdir(targetDirectory, { recursive: true })

  for (const [relativePath, entry] of manifest) {
    const { mode, objectId } = entry
    const targetPath = path.join(targetDirectory, ...relativePath.split('/'))
    await fs.promises.mkdir(path.dirname(targetPath), { recursive: true })

    if (mode === '120000') {
      const linkTarget = (
        await runGit(['cat-file', 'blob', objectId], {
          cwd: project.gitRoot,
          trimOutput: false,
        })
      ).stdout
      await fs.promises.symlink(linkTarget, targetPath)
      continue
    }
    if (mode !== '100644' && mode !== '100755') {
      throw new Error(`不支持的 Git 文件模式：${mode}`)
    }
    await writeGitBlobToFile(
      project.gitRoot,
      objectId,
      targetPath,
      mode === '100755' ? 0o755 : 0o644,
    )
  }
}

/**
 * 将本地发布标记指向本次解析时的固定提交。
 * @param {{gitRoot:string,commitSha:string,pluginConfig:any}} project 项目上下文
 * @returns {Promise<void>} 标记更新完成后结束
 */
async function updateLastPublishTag(project) {
  if (!GIT_OBJECT_ID_PATTERN.test(project.commitSha || '')) {
    throw new Error('发布上下文缺少固定的 Git commit SHA')
  }
  const pluginName = project.pluginConfig?.name
  if (!PLUGIN_NAME_PATTERN.test(pluginName || '')) throw new Error('发布上下文缺少有效的插件 ID')
  await runGit(['tag', '--force', `ztools-last-publish-plugin/${pluginName}`, project.commitSha], {
    cwd: project.gitRoot,
  })
  if (project.sourceGitPath === '.') {
    await runGit(['tag', '--force', 'ztools-last-publish', project.commitSha], {
      cwd: project.gitRoot,
    })
  }
}

/**
 * 校验 PR 分支相对官方 main 的改动严格限定在当前插件目录。
 * @param {string} repositoryDirectory 官方仓库临时目录
 * @param {string} targetGitPath 插件目标 Git 路径
 * @returns {Promise<string[]>} PR 实际变更路径
 */
async function validatePullRequestPathBoundary(repositoryDirectory, targetGitPath) {
  const diff = await runGit(['diff', '--no-renames', '--name-only', '-z', 'origin/main...HEAD'], {
    cwd: repositoryDirectory,
    trimOutput: false,
  })
  const changedPaths = diff.stdout.split('\0').filter(Boolean)
  const allowedPrefix = `${targetGitPath}/`
  const outsidePaths = changedPaths.filter((changedPath) => !changedPath.startsWith(allowedPrefix))
  if (outsidePaths.length > 0) {
    throw new Error(`发布分支包含插件目录外的改动：${outsidePaths.slice(0, 3).join('、')}`)
  }
  return changedPaths
}

/**
 * 把源码提交摘要组装成 fork commit 与 PR 标题。
 * @param {boolean} isExisting 是否更新现有插件
 * @param {string} displayName 插件展示名
 * @param {string} version 插件版本
 * @param {string[]} subjects 自上次发布后的源码提交标题
 * @returns {{commitTitle:string,commitBody:string|null,prTitle:string}} 标题信息
 */
function buildPublishTitles(isExisting, displayName, version, subjects) {
  const action = isExisting ? 'Update' : 'Add'
  const fallback = `${action} plugin ${displayName} v${version}`
  if (subjects.length === 1) {
    return { commitTitle: subjects[0], commitBody: null, prTitle: fallback }
  }
  if (subjects.length > 1) {
    return {
      commitTitle: fallback,
      commitBody: `- ${subjects.join('\n- ')}`,
      prTitle: fallback,
    }
  }
  return { commitTitle: fallback, commitBody: null, prTitle: fallback }
}

/**
 * 解析 plugin.json 的 author 字段。
 * @param {unknown} rawAuthor 原始作者字段
 * @returns {{name:string,email:string}|null} 作者身份
 */
function parseAuthor(rawAuthor) {
  if (typeof rawAuthor !== 'string' || !rawAuthor.trim()) return null
  const matched = rawAuthor.match(/^(.*?)\s*<([^>]+)>\s*$/)
  if (matched) return { name: matched[1].trim(), email: matched[2].trim() }
  return { name: rawAuthor.trim(), email: '' }
}

/**
 * 在临时 fork 分支中提交插件文件变化。
 * @param {string} repositoryDirectory 临时官方仓库目录
 * @param {string} targetGitPath 插件目标 Git 路径
 * @param {{commitTitle:string,commitBody:string|null}} titles 提交标题与正文
 * @param {any} pluginConfig plugin.json 内容
 * @param {any} githubUser 当前 GitHub 用户
 * @returns {Promise<boolean>} 是否创建了新提交
 */
async function commitPluginChanges(
  repositoryDirectory,
  targetGitPath,
  titles,
  pluginConfig,
  githubUser,
) {
  await runGit(['add', '--all', '--sparse', '--', targetGitPath], { cwd: repositoryDirectory })
  const staged = await runGit(['diff', '--cached', '--quiet', '--', targetGitPath], {
    cwd: repositoryDirectory,
    acceptedExitCodes: [0, 1],
  })
  if (staged.exitCode === 0) return false

  const configuredAuthor = parseAuthor(pluginConfig.author)
  const authorName = configuredAuthor?.name || githubUser.name || githubUser.login
  const authorEmail =
    configuredAuthor?.email || githubUser.email || `${githubUser.login}@users.noreply.github.com`
  const commitArguments = [
    'commit',
    '--no-gpg-sign',
    `--author=${authorName} <${authorEmail}>`,
    '-m',
    titles.commitTitle,
  ]
  if (titles.commitBody) commitArguments.push('-m', titles.commitBody)
  await runGit(commitArguments, {
    cwd: repositoryDirectory,
    env: {
      ...process.env,
      GIT_COMMITTER_NAME: githubUser.login,
      GIT_COMMITTER_EMAIL: `${githubUser.login}@users.noreply.github.com`,
    },
  })
  return true
}

/**
 * 生成现有发布 PR 的查询条件，只复用目标为官方 main 的 PR。
 * @param {string} username GitHub 用户名
 * @param {string} branchName 发布分支
 * @returns {string} URL 编码后的查询字符串
 */
function buildPullRequestSearchQuery(username, branchName) {
  return new URLSearchParams({
    state: 'open',
    head: `${username}:${branchName}`,
    base: 'main',
  }).toString()
}

/**
 * 查找同一用户、同一插件分支上尚未关闭的 PR。
 * @param {string} username GitHub 用户名
 * @param {string} branchName 发布分支
 * @param {string} accessToken OAuth Token
 * @returns {Promise<any|null>} 已存在的 PR
 */
async function findExistingPullRequest(username, branchName, accessToken) {
  const pullRequests = await githubRequest(
    `/repos/${CENTRAL_REPOSITORY}/pulls?${buildPullRequestSearchQuery(username, branchName)}`,
    accessToken,
  )
  return Array.isArray(pullRequests) && pullRequests.length > 0 ? pullRequests[0] : null
}

/**
 * 生成与最新版 CLI 一致的 PR 描述。
 * @param {any} pluginConfig plugin.json 内容
 * @param {boolean} isExisting 是否更新现有插件
 * @param {string|null} changelog 锁定提交中当前版本的变更说明
 * @param {string[]} commitSubjects 本次源码提交摘要
 * @returns {string} PR Markdown 描述
 */
function renderPullRequestBody(pluginConfig, isExisting, changelog, commitSubjects) {
  const displayName = pluginConfig.title || pluginConfig.name
  const changeBlock = changelog
    ? changelog
    : commitSubjects.length > 0
      ? `- ${commitSubjects.join('\n- ')}`
      : '<!-- 简要描述本次新增 / 更新内容 -->'
  const developerToolVersion = '1.0.2'
  return `## 插件信息\n\n- **名称**: ${displayName}\n- **插件ID**: ${pluginConfig.name}\n- **版本**: ${pluginConfig.version}\n- **开发者工具版本**: ${developerToolVersion}\n- **描述**: ${pluginConfig.description || 'N/A'}\n- **作者**: ${pluginConfig.author || 'N/A'}\n- **类型**: ${isExisting ? '更新' : '新增'}\n\n## 本次变更\n\n${changeBlock}\n\n## 截图 / 演示\n\n<!-- 如果是新插件或包含界面变化，请附 1-2 张截图或 GIF -->\n\n## 自检清单\n\n- [ ] plugin.json 的 name / title / version / description / author 字段均已检查\n- [ ] 已移除调试日志、未使用文件、敏感信息（.env、token、密钥等）\n- [ ] 本次 PR 的 diff 仅涉及 \`plugins/${pluginConfig.name}/\` 目录\n- [ ] 已在本地 ZTools 客户端实际加载并测试过此插件，主要功能正常\n- [ ] 同意以仓库声明的开源协议发布此插件\n\n---\n*此 PR 由 ZTools 开发者工具自动管理；后续发布会继续更新同一分支和 PR。*\n`
}

/**
 * 组装创建 PR 的请求体；新 PR 固定保持 Draft，待开发者在网页确认后再提交审核。
 * @param {{username:string,branchName:string,title:string,body:string}} input PR 元数据
 * @returns {{title:string,head:string,base:string,body:string,draft:true}} GitHub 创建 PR 请求体
 */
function buildPullRequestPayload(input) {
  return {
    title: input.title,
    head: `${input.username}:${input.branchName}`,
    base: 'main',
    body: input.body,
    draft: true,
  }
}

/**
 * 组装更新现有 Pull Request 元数据的请求体。
 *
 * 这里只同步自动管理的标题，不覆盖开发者可能已经在 GitHub 网页中补充的正文、
 * 标签或其他 PR 元数据。
 * @param {{title:string}} input 最新 PR 标题
 * @returns {{title:string}} GitHub 更新 PR 请求体
 */
function buildPullRequestUpdatePayload(input) {
  return { title: input.title }
}

/**
 * 在请求 GitHub 授权前完成本地项目预检，避免无效项目触发不必要的 Device Flow。
 * @param {{projectPath:string,configPath:string,expectedPluginName:string}} input 发布参数
 * @returns {Promise<{pluginName:string,version:string,commitSha:string,sourceDirectory:string,trackedFileCount:number,changelog:string|null}>} 已验证的本地快照摘要
 */
async function validateOpenSourcePlugin(input) {
  const project = await resolveProjectContext(input)
  return {
    pluginName: project.pluginConfig.name,
    version: project.pluginConfig.version,
    commitSha: project.commitSha,
    sourceDirectory: project.sourceDirectory,
    trackedFileCount: project.trackedFileCount,
    changelog: project.changelog,
  }
}

/**
 * 安全触发前端进度回调，回调异常不应中断发布。
 * @param {unknown} listener 进度监听器
 * @param {string} stage 发布阶段
 * @param {string} message 展示文案
 * @returns {void} 无返回值
 */
function reportProgress(listener, stage, message) {
  if (typeof listener !== 'function') return
  try {
    listener({ stage, message })
  } catch (error) {
    console.warn('【OpenSourcePublisher】【进度回调】前端回调失败', error)
  }
}

/**
 * 清理单次发布的临时仓库，清理失败不改变已完成的发布结果。
 * @param {string} temporaryRoot 单次发布的临时根目录
 * @returns {Promise<void>} 清理尝试完成后结束
 */
async function cleanupTemporaryRoot(temporaryRoot) {
  try {
    await fs.promises.rm(temporaryRoot, { recursive: true, force: true })
  } catch (error) {
    console.warn('【OpenSourcePublisher】【临时目录】清理失败', error)
  }
}

/**
 * 从本地插件 Git 提交创建或更新官方仓库 Pull Request。
 * @param {{projectPath:string,configPath:string,expectedPluginName:string,commitSha:string}} input 发布参数
 * @param {(progress:{stage:string,message:string})=>void} onProgress 进度回调
 * @returns {Promise<{pluginName:string,version:string,githubLogin:string,pullRequestUrl:string,pullRequestNumber:number,existing:boolean,draft:boolean,commitCount:number}>} 发布结果
 */
async function publishOpenSourcePlugin(input, onProgress) {
  if (!GIT_OBJECT_ID_PATTERN.test(input?.commitSha || '')) {
    throw new Error('请先完成开源发布预检')
  }
  const authenticated = await readAuthenticatedUser()
  if (!authenticated) throw new Error('请先完成 GitHub 授权')

  reportProgress(onProgress, 'validating', '正在检查 Git 项目')
  const project = await resolveProjectContext(input)
  const username = authenticated.user.login
  const branchName = `plugin/${input.expectedPluginName}`
  const targetGitPath = `plugins/${input.expectedPluginName}`
  const authEnvironment = createAuthenticatedGitEnvironment(authenticated.token)

  reportProgress(onProgress, 'fork', '正在检查 GitHub Fork')
  await ensureFork(username, authenticated.token)
  const isExisting = await pluginExistsUpstream(input.expectedPluginName, authenticated.token)
  let pullRequest = await findExistingPullRequest(username, branchName, authenticated.token)
  const existingPullRequest = Boolean(pullRequest)

  const temporaryRoot = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'ztools-open-source-publish-'),
  )
  const repositoryDirectory = path.join(temporaryRoot, 'ZTools-plugins')
  try {
    reportProgress(onProgress, 'clone', '正在准备官方插件仓库')
    await runGit(
      [
        'clone',
        '--no-checkout',
        '--filter=blob:none',
        '--single-branch',
        '--branch',
        'main',
        CENTRAL_CLONE_URL,
        repositoryDirectory,
      ],
      { cwd: temporaryRoot },
    )
    await runGit(['sparse-checkout', 'init', '--no-cone'], { cwd: repositoryDirectory })
    await runGit(['sparse-checkout', 'set', '--no-cone', `/plugins/${input.expectedPluginName}/`], {
      cwd: repositoryDirectory,
    })
    await runGit(['remote', 'add', 'fork', `https://github.com/${username}/ZTools-plugins.git`], {
      cwd: repositoryDirectory,
    })

    const remoteBranch = await runGit(
      ['ls-remote', '--exit-code', '--heads', 'fork', `refs/heads/${branchName}`],
      {
        cwd: repositoryDirectory,
        env: authEnvironment,
        acceptedExitCodes: [0, 2],
      },
    )
    const branchStrategy = resolveForkBranchStrategy(existingPullRequest, remoteBranch)
    if (branchStrategy.reuseRemoteBranch) {
      await runGit(['fetch', 'fork', `refs/heads/${branchName}:refs/remotes/fork/${branchName}`], {
        cwd: repositoryDirectory,
        env: authEnvironment,
      })
      await runGit(['checkout', '-B', branchName, `refs/remotes/fork/${branchName}`], {
        cwd: repositoryDirectory,
      })
      reportProgress(onProgress, 'validating', '正在检查远端发布分支上的协作修改')
      await validateReusablePullRequestBranch(
        project,
        repositoryDirectory,
        `refs/remotes/fork/${branchName}`,
        targetGitPath,
      )
    } else {
      await runGit(['checkout', '-B', branchName, 'origin/main'], { cwd: repositoryDirectory })
    }

    reportProgress(onProgress, 'copy', '正在同步已提交的插件源码')
    await copyTrackedPluginFiles(project, path.join(repositoryDirectory, targetGitPath))
    const titles = buildPublishTitles(
      isExisting,
      project.pluginConfig.title || project.pluginConfig.name,
      project.pluginConfig.version,
      project.commitSubjects,
    )
    const hasChanges = await commitPluginChanges(
      repositoryDirectory,
      targetGitPath,
      titles,
      project.pluginConfig,
      authenticated.user,
    )
    const changedPaths = await validatePullRequestPathBoundary(repositoryDirectory, targetGitPath)

    if (hasChanges) {
      reportProgress(onProgress, 'push', '正在推送插件分支')
      await runGit(['push', '--set-upstream', 'fork', branchName], {
        cwd: repositoryDirectory,
        env: authEnvironment,
      })
    }

    reportProgress(onProgress, 'pull_request', '正在检查 Pull Request')
    if (!pullRequest && changedPaths.length === 0) {
      throw new Error('当前插件内容与官方仓库一致，没有需要提交的变更')
    }
    if (!pullRequest) {
      pullRequest = await githubRequest(
        `/repos/${CENTRAL_REPOSITORY}/pulls`,
        authenticated.token,
        'POST',
        buildPullRequestPayload({
          username,
          branchName,
          title: titles.prTitle,
          body: renderPullRequestBody(
            project.pluginConfig,
            isExisting,
            project.changelog,
            project.commitSubjects,
          ),
        }),
      )
    } else {
      // GitHub 不会因为分支新增提交而自动更新 PR 标题；每次发布都用锁定提交中的
      // plugin.json 版本重新同步标题，确保版本号变化能够立即反映到已有 PR。
      pullRequest = await githubRequest(
        `/repos/${CENTRAL_REPOSITORY}/pulls/${pullRequest.number}`,
        authenticated.token,
        'PATCH',
        buildPullRequestUpdatePayload({ title: titles.prTitle }),
      )
    }

    try {
      await updateLastPublishTag(project)
    } catch (error) {
      console.warn('【OpenSourcePublisher】【发布标记】未能更新本地发布标记', error)
    }
    reportProgress(
      onProgress,
      'completed',
      existingPullRequest ? 'Pull Request 已更新' : 'Draft Pull Request 已创建',
    )
    return {
      pluginName: project.pluginConfig.name,
      version: project.pluginConfig.version,
      githubLogin: username,
      pullRequestUrl: pullRequest.html_url,
      pullRequestNumber: pullRequest.number,
      existing: existingPullRequest,
      draft: pullRequest.draft !== false,
      commitCount: hasChanges ? 1 : 0,
    }
  } finally {
    await cleanupTemporaryRoot(temporaryRoot)
  }
}

module.exports = {
  beginGitHubAuthorization,
  waitForGitHubAuthorization,
  cancelGitHubAuthorization,
  validateOpenSourcePlugin,
  publishOpenSourcePlugin,
  resolveProjectContext,
  copyTrackedPluginFiles,
  updateLastPublishTag,
  validatePullRequestPathBoundary,
  cleanupTemporaryRoot,
  runCommand,
  buildPublishTitles,
  buildPullRequestPayload,
  buildPullRequestUpdatePayload,
  buildPullRequestSearchQuery,
  hasRequiredTokenScopes,
  isCentralRepositoryFork,
  shouldIgnoreTrackedPath,
  readPluginTreeManifest,
  validateReusablePullRequestBranch,
  resolveForkBranchStrategy,
  readConfig,
  writeConfig,
  readChangelogSectionAtCommit,
  renderPullRequestBody,
}
