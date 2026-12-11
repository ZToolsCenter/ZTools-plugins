'use strict'

/* eslint-disable @typescript-eslint/no-require-imports -- Electron 插件 preload 由 CommonJS 运行时加载。 */

const { ipcRenderer } = require('electron')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')
const { fileURLToPath } = require('node:url')
const {
  beginGitHubAuthorization,
  waitForGitHubAuthorization,
  cancelGitHubAuthorization,
  validateOpenSourcePlugin,
  publishOpenSourcePlugin,
} = require('./open-source-publisher')
const { hasNonFileURLScheme } = require('./local-file-reference')
const { readProjectReadme } = require('./project-readme')
const { resolveDeveloperServerOrigin } = require('./server-origin')
const { validatePluginBuild } = require('./plugin-build-validation')

const PROJECT_TEMPLATES = new Set(['vue-vite', 'react-vite'])
const PROJECT_NAME_PATTERN = /^[a-z0-9-]+$/
const SERVER_ORIGIN = resolveDeveloperServerOrigin(process.env.ZTOOLS_OFFICIAL_SYNC_SERVER_URL)
const SERVER_HTTP_CLIENT = SERVER_ORIGIN.protocol === 'http:' ? http : https
const PLUGIN_RELEASE_PATH = '/api/developer/plugins/submissions'
const MAX_PLUGIN_PACKAGE_SIZE = 100 * 1024 * 1024
const MAX_PLUGIN_LOGO_SIZE = 2 * 1024 * 1024
const TEMPORARY_PLUGIN_PACKAGE_PREFIX = 'ztools-plugin-upload-'
// A 2 MiB Markdown body can grow substantially after JSON escaping.
const MAX_SERVER_RESPONSE_SIZE = 16 * 1024 * 1024

/**
 * 将捕获的异常转换为界面可展示的错误文本。
 * @param {unknown} error 捕获的异常值
 * @returns {string} 可展示的错误文本
 */
function formatError(error) {
  return error instanceof Error ? error.message : '创建项目失败'
}

/**
 * 定位开发目录或市场 ASAR 配套目录中的物理模板路径。
 * @param {'vue-vite'|'react-vite'} template 模板名称
 * @returns {string|null} 模板物理路径，不存在时返回 null
 */
function resolveTemplateDir(template) {
  const candidates = [path.join(`${__dirname}.unpacked`, template), path.join(__dirname, template)]

  // 优先读取市场安装时生成的物理目录，开发态再读取源码目录。
  return candidates.find((candidate) => fs.existsSync(candidate)) || null
}

/**
 * 用表单元数据替换模板内的插件配置占位符。
 * @param {string} projectDir 已复制完成的新项目目录
 * @param {{name:string,title:string,description?:string,platform?:string[],author?:string}} params 插件元数据
 * @returns {Promise<string>} 更新后的 plugin.json 绝对路径
 */
async function updateProjectMetadata(projectDir, params) {
  const pluginJsonPath = path.join(projectDir, 'src-ztools', 'plugin.json')
  const packageJsonPath = path.join(projectDir, 'package.json')

  // 先写入插件展示信息，再注入平台字段以保持合法 JSON。
  let pluginJson = await fs.promises.readFile(pluginJsonPath, 'utf-8')
  pluginJson = pluginJson
    .replace(/\{\{PLUGIN_NAME\}\}/g, params.name)
    .replace(/\{\{PLUGIN_TITLE\}\}/g, params.title)
    .replace(/\{\{DESCRIPTION\}\}/g, params.description || '')
    .replace(/\{\{AUTHOR\}\}/g, params.author || '')
  if (Array.isArray(params.platform) && params.platform.length > 0) {
    const parsedPlugin = JSON.parse(pluginJson)
    parsedPlugin.platform = params.platform
    pluginJson = JSON.stringify(parsedPlugin, null, 2)
  }
  await fs.promises.writeFile(pluginJsonPath, pluginJson, 'utf-8')

  // package.json 只替换项目标识与描述占位符。
  let packageJson = await fs.promises.readFile(packageJsonPath, 'utf-8')
  packageJson = packageJson
    .replace(/\{\{PROJECT_NAME\}\}/g, params.name)
    .replace(/\{\{DESCRIPTION\}\}/g, params.description || '')
  await fs.promises.writeFile(packageJsonPath, packageJson, 'utf-8')

  const changelogPath = path.join(projectDir, 'CHANGELOG.md')
  const changelog = await fs.promises.readFile(changelogPath, 'utf-8')
  await fs.promises.writeFile(
    changelogPath,
    changelog.replace(/\{\{CHANGELOG_DATE\}\}/g, new Date().toISOString().slice(0, 10)),
    'utf-8',
  )

  return pluginJsonPath
}

/**
 * 从插件自带模板创建并导入一个开发项目。
 * @param {{template:'vue-vite'|'react-vite',projectPath:string,name:string,title:string,description?:string,platform?:string[],author?:string}} params 创建项目所需参数
 * @returns {Promise<{success:boolean,pluginName?:string,error?:string}>} 创建及导入结果
 */
async function scaffoldDevProject(params) {
  let projectDir = ''
  let projectCreated = false

  try {
    // 在接触目标文件系统前阻止未知模板及越界项目名。
    if (!PROJECT_TEMPLATES.has(params?.template)) {
      throw new Error(`不支持的项目模板: ${params?.template || ''}`)
    }
    if (!PROJECT_NAME_PATTERN.test(params?.name || '')) {
      throw new Error('应用 ID 仅允许小写字母、数字和中划线')
    }
    if (!params?.projectPath || !params?.title) {
      throw new Error('项目位置和插件标题不能为空')
    }

    const templateDir = resolveTemplateDir(params.template)
    if (!templateDir) {
      throw new Error(`模板 "${params.template}" 不存在`)
    }

    projectDir = path.join(params.projectPath, params.name)
    try {
      await fs.promises.access(projectDir)
      throw new Error(`目录 "${projectDir}" 已存在`)
    } catch (error) {
      if (error instanceof Error && !('code' in error)) throw error
      if (error?.code !== 'ENOENT') throw error
    }

    // 只向确认不存在的目标目录复制，避免覆盖用户已有工程。
    await fs.promises.cp(templateDir, projectDir, { recursive: true, errorOnExist: true })
    projectCreated = true
    const pluginJsonPath = await updateProjectMetadata(projectDir, params)

    // 复用宿主现有登记能力，保持开发项目注册表行为一致。
    const result = await ipcRenderer.invoke(
      'internal:upsert-dev-project-by-config-path',
      pluginJsonPath,
    )
    if (!result?.success) {
      throw new Error(result?.error || '导入创建的项目失败')
    }
    return { success: true, pluginName: result.pluginName || params.name }
  } catch (error) {
    // 创建后的任一步失败都移除半成品；预先存在的目录从未被写入。
    if (projectCreated && projectDir) {
      await fs.promises.rm(projectDir, { recursive: true, force: true })
    }
    return { success: false, error: formatError(error) }
  }
}

/**
 * 解析 Server JSON 响应，并限制返回体大小。
 * @param {import('node:http').IncomingMessage} response HTTPS 响应
 * @returns {Promise<any>} Server 返回的 JSON 数据
 */
function readServerResponse(response) {
  return new Promise((resolve, reject) => {
    let body = ''
    let size = 0
    response.setEncoding('utf8')
    response.on('data', (chunk) => {
      size += Buffer.byteLength(chunk)
      if (size > MAX_SERVER_RESPONSE_SIZE) {
        response.destroy(new Error('Server 响应过大'))
        return
      }
      body += chunk
    })
    response.on('error', reject)
    response.on('end', () => {
      let payload
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        reject(new Error('Server 返回了无法识别的响应'))
        return
      }
      if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
        reject(
          new Error(payload?.error || `Server 请求失败（${response.statusCode || '未知状态'}）`),
        )
        return
      }
      resolve(payload)
    })
  })
}

/**
 * 以开发者工具临时令牌直接请求官方 Server。
 * @param {{method:string,path:string,token:string,headers?:Record<string,string>,writeBody?:(request:import('node:http').ClientRequest)=>Promise<void>}} options 请求参数
 * @returns {Promise<any>} Server 返回的 JSON 数据
 */
function requestDeveloperServer(options) {
  return new Promise((resolve, reject) => {
    const request = SERVER_HTTP_CLIENT.request(
      new URL(options.path, SERVER_ORIGIN),
      {
        method: options.method,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${options.token}`,
          ...options.headers,
        },
        timeout: 120000,
      },
      (response) => readServerResponse(response).then(resolve, reject),
    )
    request.on('timeout', () => request.destroy(new Error('Server 请求超时')))
    request.on('error', reject)
    Promise.resolve(options.writeBody?.(request))
      .then(() => request.end())
      .catch((error) => request.destroy(error))
  })
}

/**
 * 将文件流写入 multipart 请求，遇到背压时等待 drain。
 * @param {import('node:http').ClientRequest} request HTTPS 请求
 * @param {string} filePath 本地文件路径
 * @returns {Promise<void>}
 */
async function writeFileToRequest(request, filePath) {
  const stream = fs.createReadStream(filePath)
  for await (const chunk of stream) {
    if (!request.write(chunk)) await once(request, 'drain')
  }
}

/**
 * 将 file URL 或绝对路径解析为项目目录内的实体文件。
 * @param {unknown} rawPath 待解析路径
 * @param {unknown} rawProjectPath 插件项目根目录
 * @returns {Promise<string|null>} 合法本地路径
 */
async function resolveProjectFile(rawPath, rawProjectPath) {
  if (typeof rawPath !== 'string' || typeof rawProjectPath !== 'string') return null
  if (hasNonFileURLScheme(rawPath)) return null
  let candidate = rawPath
  if (/^file:/i.test(candidate)) candidate = fileURLToPath(candidate)
  if (!path.isAbsolute(candidate)) candidate = path.join(rawProjectPath, candidate)
  const [root, target] = await Promise.all([
    fs.promises.realpath(rawProjectPath),
    fs.promises.realpath(candidate),
  ])
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error('插件图标必须位于项目目录内')
  }
  return target
}

/**
 * 使用临时用户授权把闭源插件构建包直接提交 Server 审核。
 * @param {{token:string,metadata:Record<string,unknown>,packagePath:string,projectPath?:string|null,logoPath?:string}} input 提交参数
 * @returns {Promise<any>} 审核提交记录
 */
async function uploadPluginRelease(input) {
  if (typeof input?.token !== 'string' || !input.token) throw new Error('缺少临时用户授权')
  if (typeof input?.packagePath !== 'string' || !input.packagePath.toLowerCase().endsWith('.zpx')) {
    throw new Error('只支持上传 .zpx 构建包')
  }
  const packageStat = await fs.promises.stat(input.packagePath)
  if (
    !packageStat.isFile() ||
    packageStat.size <= 0 ||
    packageStat.size > MAX_PLUGIN_PACKAGE_SIZE
  ) {
    throw new Error('构建包不存在或超过 100MB 限制')
  }

  let logoPath = null
  let logoStat = null
  try {
    logoPath = await resolveProjectFile(input.logoPath, input.projectPath)
    if (logoPath) {
      logoStat = await fs.promises.stat(logoPath)
      if (!logoStat.isFile() || logoStat.size <= 0 || logoStat.size > MAX_PLUGIN_LOGO_SIZE) {
        throw new Error('插件图标不存在或超过 2MB 限制')
      }
    }
  } catch (error) {
    if (input.logoPath) throw error
  }

  const boundary = `----ztools-${randomBytes(16).toString('hex')}`
  const metadata = Buffer.from(JSON.stringify(input.metadata || {}), 'utf8')
  const metadataPart = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json; charset=utf-8\r\n\r\n`,
  )
  const packagePart = Buffer.from(
    `\r\n--${boundary}\r\nContent-Disposition: form-data; name="package"; filename="${path.basename(input.packagePath).replace(/["\r\n]/g, '')}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
  )
  const logoPart = logoPath
    ? Buffer.from(
        `\r\n--${boundary}\r\nContent-Disposition: form-data; name="logo"; filename="${path.basename(logoPath).replace(/["\r\n]/g, '')}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      )
    : Buffer.alloc(0)
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`)
  const contentLength =
    metadataPart.length +
    metadata.length +
    packagePart.length +
    packageStat.size +
    logoPart.length +
    (logoStat?.size || 0) +
    suffix.length

  return requestDeveloperServer({
    method: 'POST',
    path: PLUGIN_RELEASE_PATH,
    token: input.token,
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': String(contentLength),
    },
    writeBody: async (request) => {
      request.write(metadataPart)
      request.write(metadata)
      request.write(packagePart)
      await writeFileToRequest(request, input.packagePath)
      if (logoPath) {
        request.write(logoPart)
        await writeFileToRequest(request, logoPath)
      }
      request.write(suffix)
    },
  })
}

/**
 * 删除宿主为审核上传生成的一次性构建包。
 * @param {unknown} rawPackagePath 待清理的临时构建包路径
 * @returns {Promise<void>} 清理完成后结束
 */
async function cleanupTemporaryPluginPackage(rawPackagePath) {
  if (typeof rawPackagePath !== 'string' || !rawPackagePath) return
  try {
    const [temporaryDirectory, packagePath] = await Promise.all([
      fs.promises.realpath(os.tmpdir()),
      fs.promises.realpath(rawPackagePath),
    ])
    const packageName = path.basename(packagePath)
    if (
      path.dirname(packagePath) !== temporaryDirectory ||
      !packageName.startsWith(TEMPORARY_PLUGIN_PACKAGE_PREFIX) ||
      !packageName.toLowerCase().endsWith('.zpx')
    ) {
      console.warn('【PluginPublish】【临时构建包】拒绝清理非审核临时文件')
      return
    }
    await fs.promises.unlink(packagePath)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn('【PluginPublish】【临时构建包】清理失败', error)
    }
  }
}

/**
 * 提交闭源插件审核，并在请求结束后清理一次性构建包。
 * @param {{token:string,metadata:Record<string,unknown>,packagePath:string,projectPath?:string|null,logoPath?:string,temporaryPackage?:boolean}} input 提交参数
 * @returns {Promise<any>} 审核提交记录
 */
async function submitPluginRelease(input) {
  try {
    return await uploadPluginRelease(input)
  } finally {
    if (input?.temporaryPackage) {
      await cleanupTemporaryPluginPackage(input.packagePath)
    }
  }
}

/**
 * 查询当前用户指定插件的审核记录。
 * @param {{token:string,pluginName:string}} input 查询参数
 * @returns {Promise<any[]>} 审核提交记录
 */
async function fetchPluginReleaseSubmissions(input) {
  if (typeof input?.token !== 'string' || !input.token) throw new Error('缺少临时用户授权')
  const query = new URLSearchParams({ name: String(input?.pluginName || '') })
  const payload = await requestDeveloperServer({
    method: 'GET',
    path: `${PLUGIN_RELEASE_PATH}?${query.toString()}`,
    token: input.token,
  })
  return Array.isArray(payload?.items) ? payload.items : []
}

/**
 * 取消当前用户尚未审核的闭源插件提交。
 * @param {{token:string,releaseId:number}} input 取消参数
 * @returns {Promise<any>} 已取消的审核记录
 */
async function cancelPluginRelease(input) {
  if (typeof input?.token !== 'string' || !input.token) throw new Error('缺少临时用户授权')
  const releaseId = Number(input?.releaseId)
  if (!Number.isSafeInteger(releaseId) || releaseId <= 0) throw new Error('审核记录无效')
  return requestDeveloperServer({
    method: 'POST',
    path: `${PLUGIN_RELEASE_PATH}/${releaseId}/cancel`,
    token: input.token,
  })
}

/**
 * 仅访问赞赏服务的固定路径，开发者管理请求不经过宿主转发。
 * @param {{token:string,path:string,method?:string,body?:unknown}} input 请求参数
 * @returns {Promise<unknown>} 服务端结果
 */
function requestSponsorship(input) {
  if (!input?.token) throw new Error('请先登录 ZTools')
  if (!/^(overview|payout|documents|verifications|withdrawals|orders|products|ledger|service)(\/[a-zA-Z0-9_-]+)?(\?[^#]*)?$/.test(input.path)) {
    throw new Error('赞赏服务请求路径无效')
  }
  const method = input.method || 'GET'
  if (!['GET', 'POST'].includes(method)) throw new Error('不支持的请求方法')
  const body = method === 'POST' ? JSON.stringify(input.body || {}) : undefined
  return requestDeveloperServer({
    method,
    path: `/api/developer/sponsorship/${input.path}`,
    token: input.token,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    writeBody: body ? async (request) => { request.write(body) } : undefined,
  })
}

/**
 * 仅访问开发者服务端 API 管理的固定路径，仍使用短期开发者工具授权。
 * @param {{token:string,path:string,method?:string,body?:unknown}} input 请求参数
 * @returns {Promise<unknown>} 服务端结果
 */
function requestDeveloperAPIManagement(input) {
  if (!input?.token) throw new Error('请先登录 ZTools')
  const path = String(input.path || '')
  const allowed = [
    /^tokens(?:\?(?:[^#]*))?$/,
    /^tokens\/(?:revoke|rotate)(?:\?(?:[^#]*))?$/,
    /^callback(?:\?(?:[^#]*))?$/,
    /^callback\/(?:rotate-secret|deliveries|retry)(?:\?(?:[^#]*))?$/,
  ]
  if (!allowed.some((pattern) => pattern.test(path))) throw new Error('开发者 API 请求路径无效')
  const method = input.method || 'GET'
  if (!['GET', 'POST'].includes(method)) throw new Error('不支持的请求方法')
  const body = method === 'POST' ? JSON.stringify(input.body || {}) : undefined
  return requestDeveloperServer({
    method,
    path: `/api/developer/server-api/${path}`,
    token: input.token,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    writeBody: body ? async (request) => { request.write(body) } : undefined,
  })
}

window.ztoolsDeveloperPlugin = Object.freeze({
  requestSponsorship,
  requestDeveloperAPIManagement,
  scaffoldDevProject,
  readProjectReadme,
  validatePluginBuild,
  submitPluginRelease,
  cleanupTemporaryPluginPackage,
  fetchPluginReleaseSubmissions,
  cancelPluginRelease,
  beginGitHubAuthorization,
  waitForGitHubAuthorization,
  cancelGitHubAuthorization,
  validateOpenSourcePlugin,
  publishOpenSourcePlugin,
})
