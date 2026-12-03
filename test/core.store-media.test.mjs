import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { writeJson } from '../packages/core/atomic-fs.mjs'
import { createStore } from '../packages/core/state-store.mjs'
import { getCatalog, refreshCatalog } from '../packages/core/store-registry.mjs'
import { readStoreMedia } from '../packages/core/store-media.mjs'
import { createServer } from '../packages/daemon/server.mjs'
import { createServices } from '../packages/daemon/services.mjs'
import { DEFAULT_STORE_CONFIG } from '../packages/core/store-urls.mjs'
import { privateDirectory } from '../packages/core/paths.mjs'

const dsh = JSON.parse(readFileSync(new URL('../templates/dsh/manifest.json', import.meta.url), 'utf8'))
const png = readFileSync(new URL('../packages/ui/assets/deepseek-harness/icon-192.png', import.meta.url))
const screenshot = readFileSync(new URL('../packages/ui/assets/easynvr/icon.png', import.meta.url))
const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const configFor = (path, bytes) => ({ path, sha256: sha(bytes), bytes: bytes.length })
const icon = configFor('apps/dsh/icon.png', png)
const oneScreenshot = { ...configFor('apps/dsh/screenshots/chat.png', screenshot), title: '聊天页面' }
const endpoint = (image = icon) => './api/v1/store-media/dsh/' + image.sha256

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'nas-relay-store-media-'))
  t.after(() => rmSync(directory, { force: true, recursive: true }))
  return createStore(directory)
}

async function refresh(store, media, headers) {
  return refreshCatalog(store, { fetchImpl: () => Response.json({ schemaVersion: 1, apps: [dsh], media }, { headers }) })
}

test('refreshes legacy caches without an ETag once to recover media from the same index', async t => {
  const store = scratch(t)
  const registryUrl = DEFAULT_STORE_CONFIG.registryUrl
  const etag = '"already-synced"'
  writeJson(join(store.paths.state, 'store-cache.json'), {
    registryUrl, requestUrl: registryUrl, fetchedAt: '2026-12-02T00:00:00.000Z', apps: [dsh], etag,
  })
  const before = getCatalog(store)
  assert.equal(before.sourceStatus, 'cached')
  assert.equal(before.templates[0].source, 'remote')
  assert.equal(before.templates[0].media, undefined)

  const refreshed = await refreshCatalog(store, { fetchImpl(_url, { headers }) {
    if (headers?.['If-None-Match'] === etag) return new Response(null, { status: 304 })
    return Response.json({ schemaVersion: 1, apps: [dsh], media: { dsh: { icon, screenshots: [oneScreenshot] } } },
      { headers: { etag } })
  } })
  const expected = { icon: endpoint(), screenshots: [{ title: oneScreenshot.title, src: endpoint(oneScreenshot) }] }
  assert.deepEqual(refreshed.templates[0].media, expected)
  assert.equal(refreshed.updated, 1)

  await refreshCatalog(store, { fetchImpl(_url, { headers }) {
    assert.equal(headers['If-None-Match'], etag)
    return new Response(null, { status: 304 })
  } })
  assert.deepEqual(getCatalog(store).templates[0].media, expected)
})

test('optional media is filtered independently and survives a 304 or offline refresh', async t => {
  const store = scratch(t)
  assert.equal(getCatalog(store).templates[0].media, undefined)
  const legacy = await refresh(store)
  assert.equal(legacy.templates[0].media, undefined)
  const synced = await refresh(store, {
    dsh: { icon, screenshots: [
      { ...oneScreenshot, path: 'apps/another/screenshots/chat.png' },
      { ...oneScreenshot, path: 'apps/dsh/screenshots/large.png', bytes: 2 * 1024 ** 2 + 1 },
      oneScreenshot,
      { ...oneScreenshot, title: '重复截图' },
    ] },
    other: { icon: { ...icon, path: 'apps/other/icon.png' } },
  }, { etag: '"media-v1"' })
  const expected = { icon: endpoint(), screenshots: [{ title: oneScreenshot.title, src: endpoint(oneScreenshot) }] }
  assert.deepEqual(synced.templates[0].media, expected)
  assert.equal(synced.updated, 1)
  const unchanged = await refreshCatalog(store, { fetchImpl(_url, { headers }) {
    assert.equal(headers['If-None-Match'], '"media-v1"')
    return new Response(null, { status: 304 })
  } })
  assert.deepEqual(unchanged.templates[0].media, expected)
  assert.equal(unchanged.updated, 0)
  await assert.rejects(refreshCatalog(store, { fetchImpl: () => new Response(null, { status: 503 }) }))
  assert.deepEqual(getCatalog(store).templates[0].media, expected)
  const removed = await refresh(store, { dsh: { icon: { ...icon, bytes: 256 * 1024 + 1 } } })
  assert.equal(removed.templates[0].compatible, true)
  assert.equal(removed.templates[0].media, undefined)
  await assert.rejects(readStoreMedia(store, 'dsh', icon.sha256), { status: 404 })
})

test('console authenticates media and sends verified PNG and WebP as same-origin images', async t => {
  const store = scratch(t)
  const webpScreenshot = { ...configFor('apps/dsh/screenshots/sample.webp', webp), title: '预览' }
  await refresh(store, { dsh: { icon, screenshots: [webpScreenshot] } })
  const visited = []
  const services = createServices(store, { fetchStoreMedia(url) {
    visited.push(url)
    return new Response(url.endsWith('.webp') ? webp : png, { headers: { 'Content-Type': 'application/octet-stream' } })
  } })
  const server = createServer(store, services)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
    await services.close()
  })
  const url = new URL(endpoint(), 'http://127.0.0.1:' + server.address().port + '/')
  assert.equal((await fetch(url)).status, 401)
  assert.deepEqual(visited, [])
  const headers = { 'X-Relay-Bridge-Secret': store.key('internal-bridge') }
  const allowed = await fetch(url, { headers })
  assert.equal(allowed.status, 200)
  assert.equal(allowed.headers.get('content-type'), 'image/png')
  assert.equal(allowed.headers.get('cache-control'), 'no-store')
  assert.equal(allowed.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(allowed.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.deepEqual(Buffer.from(await allowed.arrayBuffer()), png)
  const head = await fetch(url, { headers, method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(Number(head.headers.get('content-length')), png.length)
  assert.equal((await head.arrayBuffer()).byteLength, 0)
  const webpResponse = await fetch(new URL(endpoint(webpScreenshot), url.origin + '/'), { headers })
  assert.equal(webpResponse.status, 200)
  assert.equal(webpResponse.headers.get('content-type'), 'image/webp')
  assert.deepEqual(Buffer.from(await webpResponse.arrayBuffer()), webp)
  assert.equal((await fetch(new URL(url.href.replace('/dsh/', '/unknown/')), { headers })).status, 404)
  assert.equal((await fetch(url, { headers: { ...headers, 'Sec-Fetch-Site': 'cross-site' } })).status, 403)
  assert.deepEqual(visited, [icon, webpScreenshot].map(image => new URL(image.path, DEFAULT_STORE_CONFIG.registryUrl).href))
})

test('coalesces parallel media fetches, falls back after a bad mirror and reuses private verified cache', async t => {
  const store = scratch(t)
  store.update(({ config }) => { config.store.githubMirrorPrefix = 'https://mirror.test/' })
  await refresh(store, { dsh: { icon } })
  const direct = new URL(icon.path, DEFAULT_STORE_CONFIG.registryUrl).href
  const visited = []
  function fetchImpl(url) {
    visited.push(url)
    return new Response(url === direct ? png : Buffer.alloc(png.length))
  }
  const parallel = await Promise.all([readStoreMedia(store, 'dsh', icon.sha256, { fetchImpl }),
    readStoreMedia(store, 'dsh', icon.sha256, { fetchImpl })])
  assert.deepEqual(parallel.map(image => image.bytes), [png, png])
  assert.deepEqual(visited, ['https://mirror.test/' + direct, direct])
  const directory = join(store.paths.state, 'store-media')
  const file = join(directory, icon.sha256)
  assert.equal(statSync(directory).mode & 0o777, 0o700)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const offline = () => { assert.fail('verified cache must not attempt network') }
  assert.deepEqual((await readStoreMedia(store, 'dsh', icon.sha256, { fetchImpl: offline })).bytes, png)
  writeFileSync(file, Buffer.alloc(png.length))
  await assert.rejects(readStoreMedia(store, 'dsh', icon.sha256, { fetchImpl: () => new Response(null, { status: 503 }) }),
    { code: 'STORE_MEDIA_UNAVAILABLE' })
})

test('refuses unsupported content, oversize responses and redirects outside allowed HTTPS hosts', async t => {
  const store = scratch(t)
  const text = Buffer.from('not an image')
  const wrong = configFor('apps/dsh/icon.png', text)
  await refresh(store, { dsh: { icon: wrong, screenshots: [oneScreenshot] } })
  await assert.rejects(readStoreMedia(store, 'dsh', wrong.sha256, { fetchImpl: () => new Response(text) }),
    { code: 'STORE_MEDIA_UNAVAILABLE' })
  const sha256 = oneScreenshot.sha256
  await assert.rejects(readStoreMedia(store, 'dsh', sha256, { fetchImpl: () => new Response(Buffer.alloc(screenshot.length + 1)) }),
    { code: 'STORE_MEDIA_UNAVAILABLE' })
  let requests = 0
  await assert.rejects(readStoreMedia(store, 'dsh', sha256, { fetchImpl() {
    requests++
    return Response.redirect('https://images.example/cover.png', 302)
  } }), { code: 'STORE_MEDIA_UNAVAILABLE' })
  assert.equal(requests, 1)
  assert.deepEqual(readdirSync(join(store.paths.state, 'store-media')), [])
})

test('media body streaming is timed out and stale in-flight references cannot be served', async t => {
  const store = scratch(t)
  await refresh(store, { dsh: { icon } })
  let cancelled = false
  const stalled = new Response(new ReadableStream({ cancel() { cancelled = true } }))
  await Promise.all([
    assert.rejects(readStoreMedia(store, 'dsh', icon.sha256, { fetchImpl: () => stalled, timeoutMs: 20 }),
      { code: 'STORE_MEDIA_UNAVAILABLE' }),
    delay(30),
  ])
  assert.equal(cancelled, true)
  let finish
  const pending = readStoreMedia(store, 'dsh', icon.sha256, { fetchImpl: () => new Promise(resolve => { finish = resolve }) })
  await refresh(store)
  finish(new Response(png))
  await assert.rejects(pending, { status: 404, code: 'STORE_MEDIA_NOT_FOUND' })
})

test('owned media cache stays bounded by both file count and total bytes', async t => {
  const store = scratch(t)
  const directory = privateDirectory(join(store.paths.state, 'store-media'))
  await refresh(store, { dsh: { icon, screenshots: [oneScreenshot] } })
  const orphan = '.' + icon.sha256 + '.123e4567-e89b-12d3-a456-426614174000.tmp'
  writeFileSync(join(directory, orphan), 'unfinished write', { mode: 0o600 })
  for (let i = 0; i < 128; i++) {
    writeFileSync(join(directory, sha(String(i))), 'cache file', { mode: 0o600 })
  }
  await readStoreMedia(store, 'dsh', icon.sha256, { fetchImpl: () => new Response(png) })
  assert.equal(readdirSync(directory).length, 128)
  assert.ok(!readdirSync(directory).includes(orphan))
  for (const id of ['large-a', 'large-b', 'large-c']) {
    const file = join(directory, sha(id))
    writeFileSync(file, '', { mode: 0o600 })
    truncateSync(file, 16 * 1024 ** 2)
  }
  await readStoreMedia(store, 'dsh', oneScreenshot.sha256, { fetchImpl: () => new Response(screenshot) })
  const stored = readdirSync(directory)
  assert.ok(stored.length <= 128)
  assert.ok(stored.reduce((sum, name) => sum + statSync(join(directory, name)).size, 0) <= 32 * 1024 ** 2)
  assert.ok(stored.includes(oneScreenshot.sha256))
})
