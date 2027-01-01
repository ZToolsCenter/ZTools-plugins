const imagePath = item => item.imagePath || (item.content?.startsWith('file://') ? item.content.slice(7) : '')

function filePaths(item) {
  const files = Array.isArray(item.files) ? item.files.map(file => file?.path) : [item.filePath]
  return files.length && files.every(path => typeof path === 'string' && path) ? files : null
}

// true 为重复，false 为不同，null 表示无法安全确认。
export async function sameFavorite(left, right) {
  if (!left || !right) return null
  if (left?.type !== right?.type) return false
  if (left.type === 'text') {
    return typeof left.content === 'string' && typeof right.content === 'string'
      ? left.content === right.content : null
  }
  if (left.type === 'file') {
    const a = filePaths(left), b = filePaths(right)
    return a && b ? a.length === b.length && a.every((path, index) => path === b[index]) : null
  }
  if (left.type === 'image') {
    const a = imagePath(left), b = imagePath(right)
    if (!a || !b || typeof window.clipbookCompareImages !== 'function') return null
    return await window.clipbookCompareImages(a, b)
  }
  return null
}
