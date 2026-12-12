import { cutout, upscale } from './inference.mjs'
import { dimensions, extend, repair } from './operations.mjs'

async function unpack(name) {
  const bytes = Uint8Array.from(atob(packed[name]), char => char.charCodeAt(0))
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function createSession(name) {
  const wasm = await unpack('runtime')
  const url = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }))
  try {
    ort.env.logLevel = "error"
    ort.env.wasm.numThreads = 1
    ort.env.wasm.wasmPaths = { 'ort-wasm-simd.wasm': url }
    return await ort.InferenceSession.create(await unpack(name), { executionProviders: ['wasm'] })
  } finally {
    URL.revokeObjectURL(url)
  }
}

self.onmessage = async ({ data: { image, mode, options, mask } }) => {
  try {
    dimensions(image.width, image.height, mode, options)
    let output = image
    if (mode === 'repair') {
      repair(image, mask)
    } else if (mode === 'extend') {
      output = extend(image, options)
    } else if (mode === 'cutout' || mode === 'upscale') {
      const session = await createSession(mode)
      postMessage({ progress: 0.1 })
      output = mode === 'cutout'
        ? await cutout(image, session, options.strength)
        : await upscale(image, session, done => postMessage({ progress: 0.1 + done * 0.9 }))
      await session.release()
    } else throw new Error('请选择处理方式')
    postMessage({ output }, [output.data.buffer])
  } catch (error) {
    postMessage({ error: error.message || '处理失败，请更换图片后重试' })
  }
}
