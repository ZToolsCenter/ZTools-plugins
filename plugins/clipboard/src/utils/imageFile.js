const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'svg',
  'ico',
  'avif'
])

/**
 * 判断单个文件项是否为受支持的图片文件。
 * @param {object | null | undefined} file 文件元数据对象。
 * @returns {boolean} 是非目录图片文件时返回 true。
 */
export function isImageFile(file) {
  if (!file || file.isDirectory || typeof file.name !== 'string') return false
  const dotIndex = file.name.lastIndexOf('.')
  if (dotIndex < 0) return false
  const ext = file.name.slice(dotIndex + 1).toLowerCase()
  return IMAGE_EXTENSIONS.has(ext)
}

/**
 * 将本地绝对路径安全转换为浏览器可加载的 file:// URL。
 * @param {string | null | undefined} filePath 本地文件绝对路径。
 * @returns {string} 编码后的 file:// URL，路径无效时返回空字符串。
 */
export function toFileUrl(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return ''
  if (filePath.startsWith('file://') || filePath.startsWith('data:')) {
    return filePath
  }

  const normalized = filePath.replace(/\\/g, '/')
  const encoded = normalized
    .split('/')
    .map((segment, index) => {
      // 保留 Windows 盘符中的冒号（例如 C:）。
      if (index === 0 && /^[a-zA-Z]:$/.test(segment)) return segment
      return encodeURIComponent(segment)
    })
    .join('/')

  return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`
}

/**
 * 判断剪贴板文件记录是否为“单张仍存在的图片文件”（常见于 QQ/微信截图写入 CF_HDROP）。
 * @param {object | null | undefined} item 已转换或原始的剪贴板记录。
 * @returns {object | null} 匹配时返回该图片文件对象，否则返回 null。
 */
export function getSingleImageFile(item) {
  if (!item || item.type !== 'file' || !Array.isArray(item.files) || item.files.length !== 1) {
    return null
  }
  const [file] = item.files
  if (!isImageFile(file) || file.exists === false || !file.path) return null
  return file
}

/**
 * 提取一条记录可用于大图预览的媒体信息。
 * @param {object | null | undefined} item 剪贴板记录项。
 * @param {object | null} [specificFile] 可选：从多文件列表中指定要预览的图片文件。
 * @returns {{ src: string, title: string, meta: string, item: object } | null} 预览载荷，不可预览时返回 null。
 */
export function getImagePreviewPayload(item, specificFile = null) {
  if (!item) return null

  if (specificFile && isImageFile(specificFile) && specificFile.exists !== false && specificFile.path) {
    return {
      src: toFileUrl(specificFile.path),
      title: specificFile.name || '图片预览',
      meta: [item.time, item.appName].filter(Boolean).join(' · '),
      item
    }
  }

  if (item.type === 'image') {
    const src = item.imagePath ? toFileUrl(item.imagePath) : (item.content || '')
    if (!src) return null
    return {
      src,
      title: item.preview || '剪贴板图片',
      meta: [item.size, item.time, item.appName].filter(Boolean).join(' · '),
      item
    }
  }

  const singleImg = getSingleImageFile(item)
  if (singleImg) {
    return {
      src: toFileUrl(singleImg.path),
      title: singleImg.name || '图片文件',
      meta: [item.time, item.appName].filter(Boolean).join(' · '),
      item
    }
  }

  return null
}

/**
 * 判断一条剪贴板记录是否应归入「图像」视图（含原生 image 与单张图片文件）。
 * @param {object | null | undefined} item 原始或已转换的剪贴板记录。
 * @returns {boolean} 属于图像类记录时返回 true。
 */
export function isImageLikeItem(item) {
  if (!item) return false
  if (item.type === 'image') return true
  return getSingleImageFile(item) !== null
}

/**
 * 计算剪贴板记录的内容去重指纹，用于展示层合并重复记录。
 * @param {object | null | undefined} item 已转换或原始的剪贴板记录。
 * @returns {string} 稳定的去重键值。
 */
export function getClipboardDedupeKey(item) {
  if (!item) return ''
  if (typeof item.hash === 'string' && item.hash) {
    return `${item.type}:hash:${item.hash}`
  }
  if (item.type === 'text') {
    return `text:${item.content ?? item.preview ?? ''}`
  }
  if (item.type === 'file') {
    const paths = Array.isArray(item.files)
      ? item.files.map(file => file.path || file.name || '').join('|')
      : (item.filePath || item.preview || '')
    return `file:${paths}`
  }
  if (item.type === 'image') {
    return `image:${item.imagePath || item.content || item.id}`
  }
  return `${item.type}:${item.id}`
}
