import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { readPrivate, writePrivate, withFileLock } from './atomic-fs.mjs'
import { listTemplates, templateInfo, validateTemplate } from './template-loader.mjs'
import { fetchTrusted, mirrorUrl } from './store-http.mjs'
import { DEFAULT_STORE_CONFIG, validateStoreConfig } from './store-urls.mjs'
import { maxIconBytes, maxScreenshotBytes, maxScreenshots, validMediaPath } from './store-image.mjs'

import { validateConsoleManifest } from './console-manifest.mjs'

const indexLimit = 2 * 1024 * 1024
const cacheLimit = indexLimit + 16 * 1024
const active = new Map()
const settingsFor = store => validateStoreConfig(store.config().store ?? DEFAULT_STORE_CONFIG)
const cachePath = (store, official = false) => join(store.paths.state, official ? 'console-store-cache.json' : 'store-cache.json')
function platform(value) {
  try { return value ? validateConsoleManifest(value) : null }
  catch { return null }
}
const fault = (message, status = 502, code = 'STORE_REFRESH_FAILED') => Object.assign(new Error(message), { status, code })

function mediaReference(appId, item, kind) {
  const limit = kind === 'icon' ? maxIconBytes : maxScreenshotBytes
  if (!item || !validMediaPath(appId, item.path, kind) ||
      typeof item.sha256 !== 'string' || item.sha256.length !== 64 || !/^[a-f0-9]{64}$/.test(item.sha256) ||
      !Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > limit) return null
  return { path: item.path, sha256: item.sha256, bytes: item.bytes }
}

function validatedMedia(source, apps) {
  const media = Object.create(null)
  if (!source || typeof source !== 'object' || Array.isArray(source)) return media
  for (const { id } of apps) {
    const input = Object.hasOwn(source, id) && source[id]
    if (!input || typeof input !== 'object' || Array.isArray(input)) continue
    const icon = mediaReference(id, input.icon, 'icon')
    const screenshots = []
    const paths = new Set()
    for (const item of Array.isArray(input.screenshots) ? input.screenshots : []) {
      const image = mediaReference(id, item, 'screenshot')
      const title = typeof item?.title === 'string' && item.title.trim()
      if (!image || paths.has(image.path) || !title || title.length > 128 || /[\u0000-\u001f\u007f]/.test(title)) continue
      paths.add(image.path)
      screenshots.push({ ...image, title })
      if (screenshots.length === maxScreenshots) break
    }
    if (icon || screenshots.length) media[id] = { ...(icon && { icon }), screenshots }
  }
  return media
}

function mediaForBrowser(id, media) {
  const link = image => './api/v1/store-media/' + id + '/' + image.sha256
  return { ...(media.icon && { icon: link(media.icon) }),
    screenshots: media.screenshots.map(image => ({ title: image.title, src: link(image) })) }
}

function validatedApps(entries) {
  const ids = new Set(), apps = []
  let skipped = 0
  for (const entry of entries) {
    try {
      const app = validateTemplate(entry, { remote: true })
      if (ids.has(app.id)) throw new Error('重复应用')
      ids.add(app.id)
      apps.push(app)
    } catch { skipped++ }
  }
  return { apps, skipped }
}

function readCache(store, settings, official = false) {
  try {
    const cache = JSON.parse(readPrivate(cachePath(store, official), cacheLimit))
    if (cache?.registryUrl !== settings.registryUrl || !Array.isArray(cache?.apps) ||
        typeof cache.fetchedAt !== 'string' || !Number.isFinite(Date.parse(cache.fetchedAt))) return null
    const { apps } = validatedApps(cache.apps)
    if (cache.apps.length && !apps.length) return null
    // Older releases cached the ETag but discarded media. Refetch the index once.
    const etag = cache.media && typeof cache.media === 'object' && !Array.isArray(cache.media) && Object.hasOwn(cache,'console') ? cache.etag : null
    return { ...cache, apps, media: validatedMedia(cache.media, apps), etag, console:platform(cache.console) }
  } catch { return null }
}

function catalog(settings, cache, builtins, sourceStatus) {
  const templates = new Map(builtins.map(item => [item.id, { ...item, source: 'builtin' }]))
  for (const app of cache?.apps ?? []) {
    const media = cache.media[app.id]
    templates.set(app.id, { ...templateInfo(app), source: 'remote', ...(media && { media: mediaForBrowser(app.id, media) }) })
  }
  return {
    ...settings,
    sourceStatus: sourceStatus ?? (cache ? 'cached' : 'builtin-only'),
    fetchedAt: cache?.fetchedAt ?? null,
    templates: [...templates.values()],
  }
}

export function getCatalog(store, { listBuiltin = listTemplates } = {}) {
  const settings = settingsFor(store)
  return catalog(settings, readCache(store, settings), listBuiltin())
}

export function findStoreMedia(store, appId, sha256) {
  const settings = settingsFor(store)
  const media = readCache(store, settings)?.media[appId]
  if (!media) return null
  const image = media.icon?.sha256 === sha256 ? media.icon : media.screenshots.find(item => item.sha256 === sha256)
  return image ? { settings, image } : null
}

async function readIndex(response) {
  const size = Number(response.headers?.get('content-length'))
  if (size > indexLimit) throw new Error('商店索引超过 2 MiB')
  if (!response.body) throw new Error('商店返回了空索引')
  let bytes = 0
  const chunks = []
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > indexLimit) throw new Error('商店索引超过 2 MiB')
    chunks.push(chunk)
  }
  let index
  try { index = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes))) }
  catch { throw new Error('商店索引不是有效的 UTF-8 JSON') }
  if (index?.schemaVersion !== 1 || !Array.isArray(index.apps)) throw new Error('商店索引格式无效')
  const result = validatedApps(index.apps)
  if (index.apps.length && !result.apps.length) throw new Error('商店索引中没有有效的应用')
  return { ...result, media: validatedMedia(index.media, result.apps), console:platform(index.platform?.console) }
}

function validETag(value) {
  return typeof value === 'string' && value.length <= 4096 && /^(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/.test(value)
}

async function fetchIndex(url, { cache, mirrorPrefix, fetchImpl, signal }) {
  const etag = cache?.requestUrl === url && validETag(cache.etag) ? cache.etag : null
  const response = await fetchTrusted(url, {
    fetchImpl, mirrorPrefix, signal, allowRegistry: true,
    ...(etag && { headers: { 'If-None-Match': etag } }),
  })
  try {
    if (response.status === 304 && etag) return { apps: cache.apps, media: cache.media, console:cache.console, etag, skipped: 0 }
    if (response.status !== 200) throw new Error(`商店返回 HTTP ${response.status}`)
    const { apps, media, skipped, console } = await readIndex(response)
    const received = response.headers?.get('etag')
    return { apps, media, console, skipped, etag: validETag(received) ? received : null }
  } finally {
    await response.body?.cancel().catch(() => {})
  }
}

async function refresh(store, settings, { fetchImpl, listBuiltin, official }) {
  const previous = readCache(store, settings, official)
  const direct = new URL(settings.registryUrl).href
  const mirror = mirrorUrl(direct, settings.githubMirrorPrefix)
  const deadline = AbortSignal.timeout(15000)
  let received, requestUrl
  for (const url of mirror ? [mirror, direct] : [direct]) {
    const accelerated = url === mirror
    try {
      received = await fetchIndex(url, {
        cache: previous, fetchImpl, mirrorPrefix: accelerated ? settings.githubMirrorPrefix : '',
        signal: accelerated ? AbortSignal.any([deadline, AbortSignal.timeout(7500)]) : deadline,
      })
      requestUrl = url
      break
    } catch (error) {
      if (accelerated) continue
      const detail = deadline.aborted ? '连接或下载超时' :
        (error.message.startsWith('商店') || error.message.startsWith('下载') ? error.message : '无法连接 GitHub')
      throw fault(`刷新商店失败：${detail}。可以稍后重试或检查 GitHub 下载设置。`)
    }
  }
  const { apps, media, etag, skipped } = received
  const cache = { registryUrl: settings.registryUrl, requestUrl, fetchedAt: new Date().toISOString(), apps, media, etag, console:received.console }
  withFileLock(store.paths.locks, 'store-cache', () => {
    if (!official && !isDeepStrictEqual(settings, settingsFor(store))) {
      throw fault('应用商店设置已更新，请重新刷新。', 409, 'STORE_CONFIG_CHANGED')
    }
    writePrivate(cachePath(store, official), JSON.stringify(cache) + '\n')
  })
  if (official) return { manifest:cache.console, fetchedAt:cache.fetchedAt }
  if (skipped) console.warn(`应用商店已跳过 ${skipped} 条无效或重复的清单`)
  const builtins = listBuiltin()
  const old = new Map(catalog(settings, previous, builtins).templates.map(({ source, ...app }) => [app.id, app]))
  const next = catalog(settings, cache, builtins, 'synced')
  let added = 0, updated = 0
  for (const { source, ...app } of next.templates) {
    if (source !== 'remote') continue
    if (!old.has(app.id)) added++
    else if (!isDeepStrictEqual(app, old.get(app.id))) updated++
  }
  return { ...next, added, updated }
}

export function getConsoleCatalog(store) {
  const primary = readCache(store, DEFAULT_STORE_CONFIG, true)
  const regular = readCache(store, DEFAULT_STORE_CONFIG)
  const trusted = [primary, regular].filter(item => item?.requestUrl === DEFAULT_STORE_CONFIG.registryUrl)
    .sort((left,right) => Date.parse(right.fetchedAt) - Date.parse(left.fetchedAt))[0]
  return { manifest:trusted?.console, fetchedAt:trusted?.fetchedAt }
}

export function refreshCatalog(store, { fetchImpl, listBuiltin = listTemplates, official = false } = {}) {
  const settings = official ? DEFAULT_STORE_CONFIG : settingsFor(store)
  const key = JSON.stringify([cachePath(store, official), settings.registryUrl, settings.githubMirrorPrefix])
  if (active.has(key)) return active.get(key)
  const pending = refresh(store, settings, { fetchImpl, listBuiltin, official }).finally(() => active.delete(key))
  active.set(key, pending)
  return pending
}
