import { createHash } from 'node:crypto'
import { constants as F, closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { withFileLock, writePrivate } from './atomic-fs.mjs'
import { privateDirectory } from './paths.mjs'
import { fetchTrusted, mirrorUrl } from './store-http.mjs'
import { verifiedImageType } from './store-image.mjs'
import { findStoreMedia } from './store-registry.mjs'

const maxCacheBytes = 32 * 1024 ** 2
const maxCacheFiles = 128
const maxDownloads = 16
const digest = /^[a-f0-9]{64}$/
const tempFile = /^\.[a-f0-9]{64}\.[a-f0-9-]{36}\.tmp$/
const downloads = new Map()
const mediaError = (status, code, message) => Object.assign(new Error(message), { status, code })
const notFound = () => mediaError(404, 'STORE_MEDIA_NOT_FOUND', '商店图片已不可用')
const unavailable = () => mediaError(502, 'STORE_MEDIA_UNAVAILABLE', '暂时无法下载或校验商店图片')
const cacheDirectory = store => privateDirectory(join(store.paths.state, 'store-media'))

function verified(bytes, image) {
  if (bytes.length !== image.bytes || createHash('sha256').update(bytes).digest('hex') !== image.sha256) {
    throw new Error('商店图片指纹或大小不符')
  }
  return { bytes, type: verifiedImageType(bytes, image.path) }
}

function ownedFile(stat) {
  return stat?.isFile() && stat.uid === process.getuid() && stat.nlink === 1
}

function cachedImage(store, image) {
  try {
    const fd = openSync(join(cacheDirectory(store), image.sha256), F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!ownedFile(stat) || (stat.mode & 0o7777) !== 0o600 || stat.size !== image.bytes) return null
      const bytes = Buffer.allocUnsafe(image.bytes)
      let offset = 0
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset, null)
        if (count === 0) return null
        offset += count
      }
      return verified(bytes, image)
    } finally { closeSync(fd) }
  } catch { return null }
}

function saveImage(store, image, bytes) {
  try {
    withFileLock(store.paths.locks, 'store-media', () => {
      const directory = cacheDirectory(store)
      const target = join(directory, image.sha256)
      const previous = lstatSync(target, { throwIfNoEntry: false })
      if (previous && !ownedFile(previous)) return
      const existing = readdirSync(directory).flatMap(name => {
        const temporary = tempFile.test(name)
        if (name === image.sha256 || (!digest.test(name) && !temporary)) return []
        const path = join(directory, name)
        const stat = lstatSync(path, { throwIfNoEntry: false })
        if (!ownedFile(stat)) return []
        if (!temporary) return [{ name, size: stat.size, modified: stat.mtimeMs }]
        unlinkSync(path)
        return []
      }).sort((a, b) => a.modified - b.modified || a.name.localeCompare(b.name))
      let total = existing.reduce((sum, file) => sum + file.size, bytes.length)
      let files = existing.length + 1
      for (const entry of existing) {
        if (total <= maxCacheBytes && files <= maxCacheFiles) break
        unlinkSync(join(directory, entry.name))
        total -= entry.size
        files--
      }
      writePrivate(target, bytes)
    }, 250)
  } catch { /* A cache write failure does not hide a verified image. */ }
}

async function fetchImage(url, image, { fetchImpl, signal, mirrorPrefix }) {
  const response = await fetchTrusted(url, {
    fetchImpl, signal, mirrorPrefix, allowRegistry: true,
    headers: { Accept: 'image/png, image/webp', 'Accept-Encoding': 'identity' },
  })
  try {
    const length = response.headers?.get('content-length')
    if (response.status !== 200 || !response.body || (length != null && Number(length) !== image.bytes)) {
      throw new Error('远程图片响应无效')
    }
    const bytes = Buffer.allocUnsafe(image.bytes)
    let offset = 0
    for await (const chunk of Readable.fromWeb(response.body, { signal })) {
      if (offset + chunk.length > bytes.length) throw new Error('远程图片超过已声明大小')
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    return verified(bytes.subarray(0, offset), image)
  } finally {
    await response.body?.cancel().catch(() => {})
  }
}

async function download(store, settings, image, { fetchImpl, timeoutMs }) {
  const direct = new URL(image.path, settings.registryUrl)
  // GitHub blob pages need the raw variant to serve the asset bytes.
  if (direct.hostname === 'github.com') direct.pathname = direct.pathname.replace(/^(\/[^/]+\/[^/]+)\/blob\//, '$1/raw/')
  const mirror = mirrorUrl(direct.href, settings.githubMirrorPrefix)
  const deadline = AbortSignal.timeout(timeoutMs)
  for (const url of mirror ? [mirror, direct.href] : [direct.href]) {
    const accelerated = url === mirror
    let verifiedImage
    try {
      verifiedImage = await fetchImage(url, image, {
        fetchImpl, mirrorPrefix: accelerated ? settings.githubMirrorPrefix : '',
        signal: accelerated ? AbortSignal.any([deadline, AbortSignal.timeout(Math.max(1, Math.floor(timeoutMs / 2)))]) : deadline,
      })
    } catch { if (accelerated) continue; throw unavailable() }
    saveImage(store, image, verifiedImage.bytes)
    return verifiedImage
  }
}

export async function readStoreMedia(store, appId, sha256, { fetchImpl, timeoutMs = 8000 } = {}) {
  if (typeof sha256 !== 'string' || sha256.length !== 64 || !digest.test(sha256)) throw notFound()
  const reference = findStoreMedia(store, appId, sha256)
  if (!reference) throw notFound()
  const { settings, image } = reference
  const cached = cachedImage(store, image)
  if (cached) return cached
  const key = JSON.stringify([store.paths.state, settings.registryUrl, settings.githubMirrorPrefix, image.path, sha256, image.bytes])
  if (!downloads.has(key)) {
    if (downloads.size >= maxDownloads) throw mediaError(503, 'STORE_MEDIA_BUSY', '正在读取商店图片，请稍后重试')
    downloads.set(key, download(store, settings, image, { fetchImpl, timeoutMs }).finally(() => downloads.delete(key)))
  }
  const result = await downloads.get(key)
  const current = findStoreMedia(store, appId, sha256)
  if (!current || current.settings.registryUrl !== settings.registryUrl ||
      current.image.path !== image.path || current.image.bytes !== image.bytes) throw notFound()
  return result
}
