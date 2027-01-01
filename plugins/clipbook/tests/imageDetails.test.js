import assert from 'node:assert/strict'
import test from 'node:test'
import { imageDimensions, imageFilePath, imageFileSize, imageFormat } from '../src/utils/imageDetails.js'

test('图片类型取保存文件的扩展名，兼容旧收藏，路径缺失时不猜测类型', () => {
  assert.equal(imageFormat({ imagePath: 'D:\\历史\\a.PnG' }), 'PNG')
  const favorite = { content: 'file:///images/a.webp' }
  assert.equal(imageFilePath(favorite), '/images/a.webp')
  assert.equal(imageFormat(favorite), 'WEBP')
  assert.equal(imageFormat({ content: '来源.jpg' }), '未知')
  assert.equal(imageFormat({}), '未知')
})

test('宿主分辨率与浏览器像素尺寸统一展示，不把文件大小当作分辨率', () => {
  for (const value of ['1280 * 720', '1280x720', '1280 × 720 px']) {
    assert.equal(imageDimensions(value), '1280 × 720 px')
  }
  assert.equal(imageDimensions('12KB'), '未知')
  assert.equal(imageDimensions(undefined), '未知')
})

test('优先使用实际字节数，图片不可读时保留宿主摘要中的大小', () => {
  assert.equal(imageFileSize(0), '0 B')
  assert.equal(imageFileSize(769), '769 B')
  assert.equal(imageFileSize(1536, '[图片] 5KB'), '1.5 KB')
  assert.equal(imageFileSize(2 ** 20), '1 MB')
  assert.equal(imageFileSize(undefined, '[图片] 17.26KB'), '17.26 KB')
  assert.equal(imageFileSize(undefined, '非大小摘要'), '未知')
  assert.equal(imageFileSize(undefined), '未知')
})
