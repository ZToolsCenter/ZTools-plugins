import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'
import {
  isImageFile,
  toFileUrl,
  getSingleImageFile,
  getImagePreviewPayload,
  isImageLikeItem,
  getClipboardDedupeKey
} from '../src/utils/imageFile.js'
import { useClipboardData } from '../src/composables/useClipboardData.js'
import { useFavorites } from '../src/composables/useFavorites.js'

test('imageFile helpers identify screenshot files and build safe file URLs', () => {
  assert.equal(isImageFile({ name: 'QQ截图20261106.PNG', isDirectory: false }), true)
  assert.equal(isImageFile({ name: 'report.pdf', isDirectory: false }), false)
  assert.equal(isImageFile({ name: 'folder.png', isDirectory: true }), false)

  assert.equal(
    toFileUrl('C:\\Users\\Test\\QQ #1\\shot 1.png'),
    'file:///C:/Users/Test/QQ%20%231/shot%201.png'
  )

  const screenshotItem = {
    id: 'f1',
    type: 'file',
    files: [{ name: 'qq.png', path: 'C:\\Temp\\qq.png', isDirectory: false, exists: true }]
  }
  assert.ok(getSingleImageFile(screenshotItem))
  assert.equal(isImageLikeItem(screenshotItem), true)
  assert.equal(getImagePreviewPayload(screenshotItem)?.src, 'file:///C:/Temp/qq.png')

  const deletedScreenshot = {
    id: 'f2',
    type: 'file',
    files: [{ name: 'qq.png', path: 'C:\\Temp\\qq.png', isDirectory: false, exists: false }]
  }
  assert.equal(getSingleImageFile(deletedScreenshot), null)
  assert.equal(isImageLikeItem(deletedScreenshot), false)
})

test('useClipboardData deduplicates history, includes single image files in image tab, and locates nearby records', async t => {
  const allItems = [
    { id: '1', type: 'text', content: 'dup', timestamp: 5000 },
    { id: '2', type: 'file', files: [{ name: 'qq.png', path: 'C:\\qq.png', isDirectory: false, exists: true }], timestamp: 4000 },
    { id: '3', type: 'text', content: 'dup', timestamp: 3000 },
    { id: '4', type: 'text', content: 'target-secret', timestamp: 2000 },
    { id: '5', type: 'text', content: 'after-target', timestamp: 1000 }
  ]

  const previous = globalThis.window
  globalThis.window = {
    ztools: {
      clipboard: {
        getHistory: async (page, size, keyword, options) => {
          const filtered = allItems.filter(item => {
            if (options?.type && item.type !== options.type) return false
            if (keyword && !(item.content || '').includes(keyword)) return false
            return true
          })
          const start = (page - 1) * size
          return {
            items: filtered.slice(start, start + size),
            total: filtered.length
          }
        }
      }
    }
  }
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })

  const tab = ref('all')
  const keyword = ref('')
  const viewPrefs = ref({ dedupeHistory: true, includeImageFilesInImageTab: true })
  const data = useClipboardData(tab, keyword, ref([]), viewPrefs)

  // 开启去重时，重复文本 'dup' 只保留最新一条 id=1
  await data.reload()
  assert.deepEqual(data.filteredData.value.map(i => i.id), ['1', '2', '4', '5'])

  // 切换到图像 Tab，单张 QQ 截图文件也能在图像栏显示
  tab.value = 'image'
  await data.reload()
  assert.deepEqual(data.filteredData.value.map(i => i.id), ['2'])

  // 从搜索结果定位附近记录，加载全部历史并返回目标下标
  const { foundIndex, foundItem } = await data.locateItemInAllHistory({ id: '4', type: 'text', content: 'target-secret' })
  assert.equal(foundIndex, 2)
  assert.equal(foundItem.id, '4')
  assert.equal(data.filteredData.value[foundIndex + 1].id, '5')
  assert.equal(getClipboardDedupeKey({ type: 'text', content: 'abc' }), 'text:abc')
})

test('useFavorites supports custom groups, safe group deletion, and group-filtered reorder', async t => {
  const store = new Map()
  const previous = globalThis.window
  globalThis.window = {
    ztools: {
      db: {
        promises: {
          get: async (key) => store.get(key) || null,
          put: async (doc) => {
            store.set(doc._id, { ...doc, _rev: '1' })
            return { ok: true }
          }
        }
      }
    }
  }
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })

  const fav = useFavorites()
  const work = await fav.createGroup('工作')
  const life = await fav.createGroup('生活')

  await fav.addFavorite({ id: 'a', type: 'text', content: 'A' }, '备注A', work.id)
  await fav.addFavorite({ id: 'b', type: 'text', content: 'B' }, '备注B', life.id)
  await fav.addFavorite({ id: 'c', type: 'text', content: 'C' }, '备注C', work.id)

  // favorites 顺序为 [c(work), b(life), a(work)]
  fav.activeGroupId.value = work.id
  assert.deepEqual(fav.visibleFavorites.value.map(i => i.id), ['c', 'a'])

  // 在「工作」分组内把第 0 条(c)拖到第 1 条(a)位置，正确映射到全局 favorites
  const moved = await fav.moveFavorite(0, 1, fav.visibleFavorites.value)
  assert.equal(moved, true)
  assert.deepEqual(fav.visibleFavorites.value.map(i => i.id), ['a', 'c'])

  // 重命名分组
  const renamed = await fav.renameGroup(work.id, '常用指令')
  assert.equal(renamed, true)
  assert.equal(fav.favoriteGroups.value[0].name, '常用指令')

  // 删除分组时，该分组下收藏不丢失，自动退回未分组
  await fav.deleteGroup(work.id)
  assert.equal(fav.activeGroupId.value, 'all')
  assert.equal(fav.groupCounts.value.ungrouped, 2)
  assert.equal(fav.favorites.value.length, 3)
})
