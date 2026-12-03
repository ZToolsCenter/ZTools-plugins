const path = require('node:path')
// Electron's shared renderer realm cannot resolve a new ESM filesystem import
// from a later UI callback. Resolve the library's own lazy loaders during preload.
const loaders = ['aiff/AiffLoader', 'apev2/Apev2Loader', 'asf/AsfLoader', 'dsdiff/DsdiffLoader',
  'dsf/DsfLoader', 'flac/FlacLoader', 'matroska/MatroskaLoader', 'mp4/Mp4Loader',
  'mpeg/MpegLoader', 'musepack/MusepackLoader', 'ogg/OggLoader', 'wav/WaveLoader', 'wavpack/WavPackLoader']

async function loadMetadata() {
  if (!process.features.require_module) {
    const { load } = await import('./metadata-parser.mjs')
    return load(loaders)
  }
  const metadata = require('music-metadata')
  const lib = path.dirname(require.resolve('music-metadata'))
  await Promise.all(loaders.map(file => Object.values(require(path.join(lib, file + '.js')))[0].load()))
  return metadata
}

const ready = loadMetadata()
ready.catch(() => {})
module.exports = { ready, async parseFile(...args) { return (await ready).parseFile(...args) } }
