'use strict'

const os = require('node:os')
const { S3Downloader, getRuntimeInfo } = require('./lib/opendal-service')

const downloader = new S3Downloader()

window.s3Downloader = {
  runtime: () => getRuntimeInfo(),
  homeDir: () => os.homedir(),
  download: (options, onProgress) => {
    const downloads = window.ztools.getPath('downloads')
    return downloader.download({ ...options, defaultDir: downloads }, onProgress)
  },
  cancel: () => downloader.cancel(),
  testConnection: (credential, bucket, key) => downloader.testConnection(credential, bucket, key)
}
