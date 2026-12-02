import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { createServer } from 'node:net'

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}

export async function startMinIO(root) {
  const executable = process.env.ZTOOLS_E2E_MINIO_PATH || 'minio'
  const port = await freePort()
  const consolePort = await freePort()
  const data = path.join(root, 'minio')
  await fs.mkdir(data)
  const accessKeyId = 'oss-drive-fixture'
  const secretAccessKey = randomBytes(24).toString('hex')
  const child = spawn(executable, ['server', data, '--address', '127.0.0.1:' + port,
    '--console-address', '127.0.0.1:' + consolePort], {
    env: { ...process.env, MINIO_ROOT_USER: accessKeyId, MINIO_ROOT_PASSWORD: secretAccessKey, MINIO_BROWSER: 'off' },
    stdio: 'ignore',
  })
  let startupError
  child.on('error', error => { startupError = error })

  let gate
  let aborts = 0
  let multipart = 0
  let objectDeletes = 0
  let denyObjectDelete = false
  const proxy = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://fixture')
    if (request.method === 'PUT' && url.searchParams.has('partNumber') && gate) {
      gate.hit = true
      await gate.wait
    }
    if (request.method === 'POST' && url.searchParams.has('uploads')) multipart += 1
    if (request.method === 'DELETE') {
      if (url.searchParams.has('uploadId')) {
        aborts += 1
      } else {
        objectDeletes += 1
        if (denyObjectDelete) {
          denyObjectDelete = false
          response.writeHead(403, { 'Content-Type': 'application/xml' })
          response.end('<Error><Code>AccessDenied</Code><Message>Access denied</Message></Error>')
          return
        }
      }
    }
    if (response.destroyed) return
    const upstream = http.request({ hostname: '127.0.0.1', port, path: request.url,
      method: request.method, headers: request.headers }, result => {
      response.writeHead(result.statusCode, result.headers)
      result.pipe(response)
    })
    upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end() })
    response.on('close', () => upstream.destroy())
    request.pipe(upstream)
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const endpoint = 'http://127.0.0.1:' + proxy.address().port
  async function close() {
    gate?.release()
    proxy.closeAllConnections()
    await new Promise(resolve => proxy.close(resolve))
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
  }
  try {
    for (let i = 0; i < 100; i += 1) {
      if (startupError) throw new Error('MinIO 启动失败，请设置 ZTOOLS_E2E_MINIO_PATH', { cause: startupError })
      if (child.exitCode !== null) throw new Error('MinIO 提前退出')
      const health = await fetch('http://127.0.0.1:' + port + '/minio/health/ready').catch(() => null)
      if (health?.ok) {
        return {
          endpoint, accessKeyId, secretAccessKey, close,
          counts: () => ({ aborts, multipart, objectDeletes }),
          denyNextObjectDelete() { denyObjectDelete = true },
          holdParts() {
            let resolve
            const wait = new Promise(done => { resolve = done })
            const hold = {
              hit: false, wait,
              release() { gate = undefined; resolve() },
            }
            gate = hold
            return hold
          },
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('MinIO 就绪超时')
  } catch (error) {
    await close()
    throw error
  }
}
