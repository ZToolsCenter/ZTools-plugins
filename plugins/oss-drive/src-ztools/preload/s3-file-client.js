'use strict'

const { createReadStream } = require('node:fs')

const MIB = 1024 * 1024

function friendlyError(error) {
  const status = error?.$metadata?.httpStatusCode
  const name = error?.Code || error?.code || error?.name
  if (name === 'InvalidAccessKeyId') return 'Access Key ID 无效'
  if (['SignatureDoesNotMatch', 'AuthorizationHeaderMalformed', 'RequestTimeTooSkewed'].includes(name)) {
    return '签名验证失败，请核对密钥、Region 和系统时间'
  }
  if (status === 301 || status === 307 || name === 'PermanentRedirect') return '请核对 Endpoint 和 Bucket 所属 Region'
  if (status === 401 || status === 403) return '访问被拒绝，请核对密钥和 Bucket 权限'
  if (status === 404 || name === 'NoSuchBucket') return '未找到 Bucket，请核对名称和 Endpoint'
  if (['TimeoutError', 'ETIMEDOUT', 'AbortError'].includes(name)) return '请求超时或已取消'
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET'].includes(name)) return '无法连接存储节点，请检查 Endpoint 和网络'
  if (/^(CERT_|ERR_TLS_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_)/.test(name ?? '')) return '存储节点的 TLS 证书验证失败'
  if (status === 429 || status >= 500) return '存储服务暂时不可用，请重试'
  return status ? '存储请求失败（HTTP ' + status + '）' : '存储请求失败，请检查文件和连接配置'
}

class S3FileClient {
  constructor(profile, credentials) {
    const sdk = require('@aws-sdk/client-s3')
    const { NodeHttpHandler } = require('@smithy/node-http-handler')
    this.sdk = sdk
    this.profile = profile
    this.client = new sdk.S3Client({
      endpoint: profile.endpoint || undefined,
      region: profile.region,
      forcePathStyle: profile.pathStyle,
      followRegionRedirects: false,
      credentials,
      maxAttempts: 3,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      requestHandler: new NodeHttpHandler({ connectionTimeout: 8_000, socketTimeout: 60_000 }),
    })
  }

  async probe(signal) {
    try {
      await this.client.send(new this.sdk.HeadBucketCommand({ Bucket: this.profile.bucket }), { abortSignal: signal })
      return { ok: true, message: 'Bucket 可访问，写入权限以实际上传结果为准。' }
    } catch (error) {
      if (error?.$metadata?.httpStatusCode === 403) {
        return { ok: false, message: 'Bucket 探测被拒绝。若密钥只允许写入，仍可保存后尝试上传。' }
      }
      return { ok: false, message: friendlyError(error) }
    }
  }

  async upload(file, signal, onProgress) {
    const { Upload } = require('@aws-sdk/lib-storage')
    const body = createReadStream(file.path)
    const params = {
      Bucket: this.profile.bucket,
      Key: file.key,
      Body: body,
      ContentLength: file.size,
      ContentType: file.contentType,
      ContentDisposition: 'attachment',
    }
    const upload = new Upload({
      client: this.client, params, queueSize: 2,
      partSize: Math.max(8 * MIB, Math.ceil(file.size / 10_000 / MIB) * MIB),
      leavePartsOnError: false,
    })
    // Wait for the SDK to finish its multipart cleanup. An already-sent
    // final commit can still succeed and should be recorded as complete.
    this.client.middlewareStack.add((next, context) => async args => {
      if (context.commandName !== 'AbortMultipartUploadCommand') signal.throwIfAborted()
      return next(args)
    }, { step: 'initialize', name: 'ossDriveCancellation' })
    const cancel = () => body.destroy()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      signal.throwIfAborted()
      upload.on('httpUploadProgress', ({ loaded }) => onProgress(loaded))
      await upload.done()
    } catch (error) {
      throw new Error(friendlyError(error))
    } finally {
      signal.removeEventListener('abort', cancel)
      body.destroy()
    }
  }

  async signedLink(key) {
    const { getSignedUrl } = require('@aws-sdk/s3-request-presigner')
    const command = new this.sdk.GetObjectCommand({
      Bucket: this.profile.bucket,
      Key: key,
    })
    return getSignedUrl(this.client, command, { expiresIn: 3600 })
  }

  async deleteObject(key) {
    try {
      await this.client.send(new this.sdk.DeleteObjectCommand({
        Bucket: this.profile.bucket,
        Key: key,
      }), { abortSignal: AbortSignal.timeout(30_000) })
    } catch (error) {
      if (error?.$metadata?.httpStatusCode === 403) {
        throw new Error('删除被拒绝，请检查访问密钥的对象删除权限和 Bucket 的保留策略')
      }
      throw new Error(friendlyError(error))
    }
  }

  publicLink(key) {
    if (!this.profile.publicBase) throw new Error('此连接未配置公开访问域名')
    const relative = key.split('/').map(encodeURIComponent).join('/')
    return this.profile.publicBase + '/' + relative
  }

  close() {
    this.client.destroy()
  }
}

module.exports = { S3FileClient }
