const path = require('path')
const fs = require('fs')

const ENABLED_BROWSERS_KEY = 'bookmarks_enabled_browsers'

const SUPPORTED_BROWSERS = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    icon: 'chrome.png',
    getDataDir (appData) {
      if (process.platform === 'win32') {
        return process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google/Chrome/User Data') : ''
      }
      if (process.platform === 'darwin') {
        const appDataPath = appData || path.join(process.env.HOME, 'Library/Application Support')
        return path.join(appDataPath, 'Google/Chrome')
      }
      return ''
    }
  },
  {
    id: 'edge',
    name: 'Microsoft Edge',
    icon: 'edge.png',
    getDataDir (appData) {
      if (process.platform === 'win32') {
        return process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft/Edge/User Data') : ''
      }
      if (process.platform === 'darwin') {
        const appDataPath = appData || path.join(process.env.HOME, 'Library/Application Support')
        return path.join(appDataPath, 'Microsoft Edge')
      }
      return ''
    }
  },
  {
    id: 'egolite',
    name: 'ego lite',
    icon: 'egolite.png',
    getDataDir (appData) {
      if (process.platform === 'win32') {
        return process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Citro Labs/ego lite/User Data') : ''
      }
      if (process.platform === 'darwin') {
        const appDataPath = appData || path.join(process.env.HOME, 'Library/Application Support')
        return path.join(appDataPath, 'Citro Labs/ego lite')
      }
      return ''
    }
  }
]

const VALID_BROWSER_IDS = new Set(SUPPORTED_BROWSERS.map(b => b.id))

function getDbStorage () {
  if (typeof window !== 'undefined' && window.ztools && window.ztools.dbStorage) {
    return window.ztools.dbStorage
  }
  return null
}

function getEnabledBrowsers () {
  const storage = getDbStorage()
  if (!storage || typeof storage.getItem !== 'function') {
    return SUPPORTED_BROWSERS.map(b => b.id)
  }
  try {
    let raw = storage.getItem(ENABLED_BROWSERS_KEY)
    if (raw === null || raw === undefined) {
      return SUPPORTED_BROWSERS.map(b => b.id)
    }
    if (typeof raw === 'string') {
      raw = JSON.parse(raw)
    }
    if (Array.isArray(raw)) {
      return raw.filter(id => VALID_BROWSER_IDS.has(id))
    }
  } catch (e) {}
  return SUPPORTED_BROWSERS.map(b => b.id)
}

function setEnabledBrowsers (browserIds) {
  const validIds = Array.isArray(browserIds)
    ? Array.from(new Set(browserIds.filter(id => VALID_BROWSER_IDS.has(id))))
    : SUPPORTED_BROWSERS.map(b => b.id)
  const storage = getDbStorage()
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(ENABLED_BROWSERS_KEY, JSON.stringify(validIds))
    } catch (e) {}
  }
  BOOKMARKS_DATA = null
  return validIds
}

function getBrowserStatusList (appData) {
  const enabledSet = new Set(getEnabledBrowsers())
  return SUPPORTED_BROWSERS.map(browser => {
    const dataDir = browser.getDataDir(appData)
    const detected = Boolean(dataDir && fs.existsSync(dataDir))
    return {
      id: browser.id,
      name: browser.name,
      icon: browser.icon,
      enabled: enabledSet.has(browser.id),
      detected,
      dataDir
    }
  })
}

function getProfileDirs (dataDir) {
  try {
    return fs.readdirSync(dataDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && (entry.name === 'Default' || /^Profile \d+$/.test(entry.name)))
      .map(entry => entry.name)
      .sort((a, b) => {
        if (a === 'Default') return -1
        if (b === 'Default') return 1
        return parseInt(a.slice(8), 10) - parseInt(b.slice(8), 10)
      })
  } catch (e) {
    return ['Default', 'Profile 1', 'Profile 2', 'Profile 3', 'Profile 4', 'Profile 5']
  }
}

function getBookmarks (dataDir, browser) {
  const profiles = getProfileDirs(dataDir)
  const bookmarkFiles = ['Bookmarks', 'AccountBookmarks']
  const bookmarksData = []
  const seen = new Set()
  const icon = browser + '.png'

  for (const profile of profiles) {
    for (const fileName of bookmarkFiles) {
      const bookmarkPath = path.join(dataDir, profile, fileName)
      if (!fs.existsSync(bookmarkPath)) continue
      try {
        const data = JSON.parse(fs.readFileSync(bookmarkPath, 'utf-8'))
        if (!data || !data.roots || typeof data.roots !== 'object') continue
        const getUrlData = (item, folder) => {
          if (!item || !Array.isArray(item.children)) return
          item.children.forEach(c => {
            if (c.type === 'url') {
              const title = c.name || ''
              const key = `${folder}\0${title}\0${c.url}`
              if (seen.has(key)) return
              seen.add(key)
              bookmarksData.push({
                addAt: parseInt(c.date_added, 10) || 0,
                title,
                description: (folder ? '「' + folder + '」' : '') + c.url,
                url: c.url,
                browser,
                icon
              })
            } else if (c.type === 'folder') {
              getUrlData(c, folder ? folder + ' - ' + c.name : c.name)
            }
          })
        }
        getUrlData(data.roots.bookmark_bar, '')
        getUrlData(data.roots.other, '')
        getUrlData(data.roots.synced, '')
      } catch (e) {}
    }
  }
  return bookmarksData
}

let BOOKMARKS_DATA = null

function isBookmarksLoaded () {
  return Array.isArray(BOOKMARKS_DATA)
}

function readBookmarksData (appData, enabledBrowsers) {
  BOOKMARKS_DATA = []
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return
  }
  const enabledSet = new Set(Array.isArray(enabledBrowsers) ? enabledBrowsers : getEnabledBrowsers())
  for (const browser of SUPPORTED_BROWSERS) {
    if (!enabledSet.has(browser.id)) continue
    const dataDir = browser.getDataDir(appData)
    if (dataDir && fs.existsSync(dataDir)) {
      BOOKMARKS_DATA.push(...getBookmarks(dataDir, browser.id))
    }
  }
  if (BOOKMARKS_DATA.length > 0) {
    BOOKMARKS_DATA = BOOKMARKS_DATA.sort((a, b) => a.addAt - b.addAt)
  }
}

function searchBookmarks (searchWord) {
  if (!Array.isArray(BOOKMARKS_DATA) || BOOKMARKS_DATA.length === 0) return []
  searchWord = searchWord.trim()
  if (!searchWord) return []
  if (/\S\s+\S/.test(searchWord)) {
    const regexTexts = searchWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').split(/\s+/)
    const searchRegexs = regexTexts.map(rt => new RegExp(rt, 'i'))
    return BOOKMARKS_DATA.filter(x => (
      !searchRegexs.find(r => x.title.search(r) === -1) || !searchRegexs.find(r => x.description.search(r) === -1)
    ))
  }
  const regexText = searchWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const searchRegex = new RegExp(regexText, 'i')
  return BOOKMARKS_DATA.filter(x => (
    x.title.search(searchRegex) !== -1 || x.description.search(searchRegex) !== -1
  ))
}

module.exports = {
  SUPPORTED_BROWSERS,
  readBookmarksData,
  searchBookmarks,
  isBookmarksLoaded,
  getEnabledBrowsers,
  setEnabledBrowsers,
  getBrowserStatusList,
  BOOKMARKS_DATA,
  getBookmarks
}