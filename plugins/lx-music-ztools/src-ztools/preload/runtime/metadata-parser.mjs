import * as metadata from 'music-metadata'

export async function load(loaders) {
  const entry = import.meta.resolve('music-metadata')
  await Promise.all(loaders.map(async file => {
    const module = await import(new URL(file + '.js', entry).href)
    await Object.values(module)[0].load()
  }))
  return metadata
}
