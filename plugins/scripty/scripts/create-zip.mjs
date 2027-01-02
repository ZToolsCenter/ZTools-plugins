import fs from 'node:fs'
import path from 'node:path'
import yazl from 'yazl'
import { DIST_ROOT, ROOT, listFiles, readJson } from './build-lib.mjs'

const { ZipFile } = yazl

/** Creates an installable plugin archive from the finalized dist directory. */
async function main() {
  const manifest = readJson(path.join(DIST_ROOT, 'plugin.json'))
  const packageJson = readJson(path.join(ROOT, 'package.json'))
  const name = String(manifest.name || packageJson.name || 'plugin').replace(/[^a-zA-Z0-9_-]/g, '-')
  const version = String(manifest.version || packageJson.version || '0.0.0')
  const releaseDir = path.join(ROOT, 'release')
  fs.mkdirSync(releaseDir, { recursive: true })
  const zipPath = path.join(releaseDir, `${name}-${version}.zip`)
  try {
    fs.rmSync(zipPath, { force: true })
  } catch {}

  await new Promise((resolve, reject) => {
    const zipFile = new ZipFile()
    const output = fs.createWriteStream(zipPath)
    output.on('close', resolve)
    output.on('error', reject)
    zipFile.outputStream.on('error', reject)
    for (const relativePath of listFiles(DIST_ROOT)) {
      const absolutePath = path.join(DIST_ROOT, ...relativePath.split('/'))
      const stat = fs.statSync(absolutePath)
      zipFile.addFile(absolutePath, relativePath, { mtime: stat.mtime, mode: stat.mode })
    }
    zipFile.outputStream.pipe(output)
    zipFile.end()
  })

  const size = fs.statSync(zipPath).size
  console.log(JSON.stringify({ zip: path.relative(ROOT, zipPath).replaceAll('\\', '/'), files: listFiles(DIST_ROOT).length, bytes: size }, null, 2))
}

await main()
