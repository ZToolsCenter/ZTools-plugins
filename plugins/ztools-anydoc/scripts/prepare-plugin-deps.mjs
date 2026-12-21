// 把插件运行时需要的 node_modules 复制到 src-ztools/preload/node_modules。
// 只在构建时跑；插件目录里的这份是产物，不需要手动维护。
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const target = path.join(root, 'src-ztools', 'preload', 'node_modules')
const requireFromRoot = createRequire(path.join(root, 'package.json'))

const roots = ['@firecrawl/anydoc', 'tar', 'iconv-lite']

const seen = new Set()

function canResolve(name, resolver) {
  try {
    resolver.resolve(`${name}/package.json`)
    return true
  } catch {
    return false
  }
}

function resolvePkgDir(name, resolver) {
  try {
    const pkgJson = resolver.resolve(`${name}/package.json`)
    return { dir: path.dirname(pkgJson), pkg: JSON.parse(readFileSync(pkgJson, 'utf-8')) }
  } catch (error) {
    throw new Error(`找不到依赖 ${name}：${error.message}`)
  }
}

function collect(name, resolver = requireFromRoot) {
  if (seen.has(name)) return
  seen.add(name)
  const { dir, pkg } = resolvePkgDir(name, resolver)
  const dest = path.join(target, ...name.split('/'))
  mkdirSync(path.dirname(dest), { recursive: true })
  cpSync(dir, dest, {
    recursive: true,
    dereference: true,
    // 不拷包里用不到的文档和测试
    filter: (src) => !/[\\/](README\.md|CHANGELOG\.md|\.github)$/i.test(src)
  })

  // 依赖解析锚定在各自包目录，兼容 npm 提升和 pnpm 的嵌套布局
  const childResolver = createRequire(path.join(dir, 'package.json'))
  for (const dep of Object.keys(pkg.dependencies || {})) {
    collect(dep, childResolver)
  }
  // 可选依赖（如 anydoc 的各平台原生包）由 npm 按当前系统决定安装了哪个，装了的才复制
  for (const dep of Object.keys(pkg.optionalDependencies || {})) {
    if (canResolve(dep, childResolver)) collect(dep, childResolver)
  }
}

if (existsSync(target)) {
  // Windows 上正在运行的插件可能短暂占用文件，重试几次
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      rmSync(target, { recursive: true, force: true })
      break
    } catch (error) {
      if (attempt === 2) console.warn(`[prepare-plugin-deps] 清理旧目录失败（${error.code}），将尝试覆盖复制`)
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
    }
  }
}
mkdirSync(target, { recursive: true })
for (const name of roots) collect(name)

if (![...seen].some((name) => name.startsWith('@firecrawl/anydoc-'))) {
  throw new Error('未找到 @firecrawl/anydoc 的平台原生包，请重新执行 npm install（不要跳过 optionalDependencies）')
}

console.log(`[prepare-plugin-deps] copied ${seen.size} packages -> ${path.relative(root, target)}`)
