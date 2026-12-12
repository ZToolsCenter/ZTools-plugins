const { boards, permitted } = require('./sources.cjs')
const { createRanking } = require('./ranking.cjs')
const storage = window.ztools?.dbStorage
const storageKey = 'saved-v1'
const isSafe = item => typeof item?.title === 'string' && permitted(item.id, item.url)
window.hotRank = {
  boards,
  load: createRanking(storage),
  saved() {
    const items = storage?.getItem(storageKey)
    return Array.isArray(items) ? items.filter(isSafe).slice(0, 150) : []
  },
  save(items) {
    if (!storage || !Array.isArray(items) || items.length > 150 || !items.every(isSafe)) {
      throw new Error('收藏保存失败，请检查本地存储')
    }
    storage.setItem(storageKey, JSON.parse(JSON.stringify(items)))
  },
  open(item) {
    if (!isSafe(item)) throw new Error('此链接不属于当前榜单')
    return window.ztools.shellOpenExternal(item.url)
  }
}
