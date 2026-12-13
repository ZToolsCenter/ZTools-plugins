import { readFile, writeFile, copyFile, mkdir, rm, cp, readdir } from 'node:fs/promises'
import { gzipSync, deflateRawSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { rollup } from '@rollup/wasm-node'

const weights = {
  cutout: ['u2netp.onnx', '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8',
    'https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx'],
  upscale: ['super.onnx', '85f36ff88cc504a24af5e0602148bc56a8aa09a58eca8c0da2756f3e8186035e',
    'https://media.githubusercontent.com/media/onnx/models/main/validated/vision/super_resolution/sub_pixel_cnn_2016/model/super-resolution-10.onnx']
}

const cache = 'node_modules/.local'
await mkdir(cache, { recursive: true })
async function acquire([name, sha, url]) {
  const check = buffer => createHash('sha256').update(buffer).digest('hex') === sha
  const local = await readFile(cache + '/' + name).catch(() => null)
  if (local && check(local)) return local
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
      if (!response.ok) throw new Error(name + ' HTTP ' + response.status)
      const bytes = Buffer.from(await response.arrayBuffer())
      if (!check(bytes)) throw new Error(name + ' SHA-256 校验失败')
      await writeFile(cache + '/' + name, bytes)
      return bytes
    } catch (error) {
      if (attempt === 3) throw error
      await new Promise(resolve => setTimeout(resolve, 1200 * attempt))
    }
  }
}

async function compile(input) {
  const build = await rollup({ input: 'src/' + input + '.mjs' })
  const { output } = await build.generate({ format: 'iife' })
  await build.close()
  return output[0].code
}

// Build the browser assets into a file-safe worker. No network or file reads at inference time.
const ort = 'node_modules/onnxruntime-web/dist/'
const compressed = bytes => gzipSync(bytes, { level: 9 }).toString('base64')
const resources = { runtime: compressed(await readFile(ort + 'ort-wasm-simd.wasm')) }
for (const [id, spec] of Object.entries(weights)) resources[id] = compressed(await acquire(spec))

const runtime = await readFile(ort + 'ort.wasm.min.js', 'utf8')
const engine = runtime + '\nconst packed = ' + JSON.stringify(resources) + ';\n' + await compile('worker')
await rm('dist', { recursive: true, force: true })
await mkdir('dist')
await Promise.all(['index.html', 'logo.svg', 'plugin.json', 'styles.css'].map(name => copyFile(name, 'dist/' + name)))
for (const folder of ['preload', 'licenses']) await cp(folder, 'dist/' + folder, { recursive: true })
await writeFile('dist/engine.js', 'window.studioEngine=' + JSON.stringify(engine) + ';\n')
await writeFile('dist/studio.js', await compile('studio'))
let estimate = 22
for (const path of await readdir('dist', { recursive: true, withFileTypes: true })) {
  if (!path.isFile()) continue
  const file = await readFile(path.parentPath + '/' + path.name)
  estimate += deflateRawSync(file, { level: 9 }).length + 200
}
console.log('Estimated ZIP', estimate, 'bytes')
if (estimate > 14_500_000) throw new Error('Exceeded ZIP budget')
