// 兼容旧收藏的 file:// 地址；不把缓存路径当作来源应用。
export function imageFilePath(item) {
  return item.imagePath || (item.content?.startsWith('file://') ? item.content.slice(7) : '')
}

export function imageFormat(item) {
  const ext = imageFilePath(item).match(/\.(png|jpe?g|gif|webp|bmp|svg|tiff?|avif|heic|ico)$/i)?.[1]
  return ext?.toUpperCase() || '未知'
}

export function imageDimensions(resolution) {
  const match = /^(\d+)\s*[*x×]\s*(\d+)(?:\s*px)?$/i.exec(String(resolution ?? '').trim())
  return match ? `${match[1]} × ${match[2]} px` : '未知'
}

export function imageFileSize(bytes, preview) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    // 文件已被清理时，宿主或收藏仍可能保留「[图片] 12.34KB」摘要。
    const match = /^(?:\[图片\]\s*)?(\d+(?:\.\d+)?)\s*([KMG]?B)$/i.exec(preview?.trim() || '')
    return match ? `${match[1]} ${match[2].toUpperCase()}` : '未知'
  }
  const units = ['B', 'KB', 'MB', 'GB']
  let unit = 0
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024
    unit++
  }
  return `${Number(bytes.toFixed(2))} ${units[unit]}`
}
