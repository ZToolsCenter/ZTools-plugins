// 校验新手指南的步骤定义与 data-tour 锚点登记表保持一致：
// 从项目根目录执行 node --test scripts/test-tour.mjs，无需启动宿主。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, readdir, access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runnerImport } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const registry = JSON.parse(await readFile(join(root, 'scripts/tour-selectors.json'), 'utf8'))
const { module: { GUIDE_TOUR_STEPS, GUIDE_TOUR_VERSION } } = await runnerImport('./src/data/guideTour.ts', { configFile: false })
const tourId = `guide-tour-${GUIDE_TOUR_VERSION}`
const pages = new Set(['recognize', 'translate', 'history', 'settings'])

/** 从登记项的 selector 字段取出 data-tour 锚点名。 */
function anchorOf(entry) {
  return /^data-tour="([a-z0-9-]+)"$/.exec(entry.selector)?.[1]
}

/** 递归扫描 src 下所有 .vue 文件，收集模板里的 data-tour 锚点及所在文件。 */
async function collectAnchors(dir = join(root, 'src'), found = new Map()) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, item.name)
    if (item.isDirectory()) await collectAnchors(full, found)
    else if (item.name.endsWith('.vue')) {
      const source = await readFile(full, 'utf8')
      const file = full.slice(root.length + 1).replaceAll('\\', '/')
      // 只收集静态 kebab-case 锚点，跳过模板里动态拼接的 `data-tour="${selector}"` 选择器。
      for (const match of source.matchAll(/data-tour="([a-z0-9-]+)"/g)) {
        if (found.has(match[1])) found.get(match[1]).push(file)
        else found.set(match[1], [file])
      }
    }
  }
  return found
}
const anchors = await collectAnchors()

test('登记表字段完整，锚点唯一且确实写在声明的组件里', async () => {
  assert.ok(registry.length > 0, '登记表不能为空')
  const seen = new Set()
  for (const entry of registry) {
    const anchor = anchorOf(entry)
    assert.ok(anchor, `selector 需为 data-tour="kebab-case"：${entry.selector}`)
    assert.ok(!seen.has(anchor), `锚点重复登记：${anchor}`)
    seen.add(anchor)
    assert.ok(pages.has(entry.page), `未知页面：${entry.page}`)
    assert.ok(Array.isArray(entry.tours) && entry.tours.includes(tourId), `${anchor} 未登记当前引导 ${tourId}`)
    assert.match(entry.verified, /^\d{4}-\d{2}-\d{2}$/, `${anchor} 缺少校验日期`)
    await access(join(root, entry.component))
    const source = await readFile(join(root, entry.component), 'utf8')
    assert.ok(source.includes(`data-tour="${anchor}"`), `${entry.component} 中找不到 data-tour="${anchor}"`)
  }
})

test('源码里的 data-tour 锚点全部登记，没有孤立锚点', () => {
  const registered = new Set(registry.map(anchorOf))
  for (const [anchor, files] of anchors) {
    assert.ok(registered.has(anchor), `源码中的 data-tour="${anchor}"（${files.join('、')}）未登记到 tour-selectors.json`)
  }
})

test('引导步骤与登记表一致，页面、锚点与引导版本互相对应', () => {
  const byAnchor = new Map(registry.map(entry => [anchorOf(entry), entry]))
  const used = new Set()
  const ids = new Set()
  for (const step of GUIDE_TOUR_STEPS) {
    assert.ok(step.id && !ids.has(step.id), `步骤 id 为空或重复：${step.id}`)
    ids.add(step.id)
    assert.ok(step.title.trim() && step.body.trim(), `${step.id} 缺少标题或正文`)
    if (!step.target) continue
    assert.ok(pages.has(step.page), `${step.id} 高亮步骤必须声明所在页面`)
    assert.ok(['top', 'bottom'].includes(step.placement), `${step.id} 缺少合法的首选方位`)
    const entry = byAnchor.get(step.target)
    assert.ok(entry, `${step.id} 的目标锚点 ${step.target} 未登记`)
    assert.equal(entry.page, step.page, `${step.id} 的页面与登记表不一致`)
    assert.ok(anchors.has(step.target), `${step.id} 的目标 ${step.target} 不在任何组件模板中`)
    assert.ok(!used.has(step.target), `锚点被多个步骤重复使用：${step.target}`)
    used.add(step.target)
  }
  for (const anchor of byAnchor.keys()) {
    assert.ok(used.has(anchor), `登记表里的 ${anchor} 未被任何引导步骤使用`)
  }
})

test('步骤结构完整：欢迎与结束为居中卡片，步骤数量保持精简', () => {
  assert.equal(GUIDE_TOUR_STEPS[0].variant, 'intro')
  assert.equal(GUIDE_TOUR_STEPS[0].target, undefined)
  assert.equal(GUIDE_TOUR_STEPS.at(-1).variant, 'outro')
  assert.equal(GUIDE_TOUR_STEPS.at(-1).target, undefined)
  const spotSteps = GUIDE_TOUR_STEPS.filter(step => step.variant === 'spot')
  assert.ok(spotSteps.length >= 3 && spotSteps.length <= 6, `高亮步骤应为 3-6 步，当前 ${spotSteps.length} 步`)
  assert.ok(GUIDE_TOUR_STEPS.length <= 9, '引导总步数不宜超过 9 步')
  assert.equal(GUIDE_TOUR_VERSION, 'v1')
})
