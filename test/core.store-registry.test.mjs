import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readJson, writeJson } from '../packages/core/atomic-fs.mjs'
import { createStore } from '../packages/core/state-store.mjs'
import { getCatalog, refreshCatalog } from '../packages/core/store-registry.mjs'
import { DEFAULT_STORE_CONFIG, validateStoreConfig } from '../packages/core/store-urls.mjs'
import { listTemplates, validateTemplate } from '../packages/core/template-loader.mjs'

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'nas-relay-registry-'))
  t.after(() => rmSync(directory, { force: true, recursive: true }))
  return createStore(directory)
}

function binaryTemplate(id = 'files', version = '1.0.0') {
  return {
    schemaVersion: 1, id, name: '文件管理', icon: 'files', defaultVersion: version,
    screenshots: [{ title: '文件列表', preset: 'folders' }],
    versions: [{ version, strategies: [{
      type: 'single-binary', binary: 'bin/files', format: 'tar.gz',
      url: 'https://github.com/publisher/files/releases/download/v1.0.0/files.tar.gz', sha256: 'a'.repeat(64),
    }] }],
    runtime: {
      adapter: 'process', wrapper: 'generic-process', bindHost: '127.0.0.1', defaultPort: 3091,
      argsTemplate: ['--bind', '{{BIND_HOST}}:{{PORT}}', '--root', '{{WORKSPACE_DIR}}'],
      envTemplate: { HOME: '{{HOME_DIR}}' },
      readiness: { type: 'http', path: '{{MOUNT_PATH}}/', expectedStatuses: [200, 302], timeoutMs: 10000 },
    },
    routing: { defaultSlug: id, authMode: 'relay-gateway-session', stripPrefix: false, websocketPaths: [] },
  }
}

const response = (apps, headers) => Response.json({ schemaVersion: 1, apps }, { headers })
const ids = catalog => catalog.templates.map(item => [item.id, item.source])

test('old configurations persist store defaults without republishing the routes', t => {
  const store = scratch(t)
  const location = join(store.paths.state, 'config.json')
  const config = readJson(location)
  delete config.store
  writeJson(location, config)
  const previousRoute = store.routes()
  const reopened = createStore(store.root)
  assert.deepEqual(reopened.config().store, DEFAULT_STORE_CONFIG)
  assert.deepEqual(readJson(location).store, DEFAULT_STORE_CONFIG)
  assert.deepEqual(reopened.routes(), previousRoute)
})

test('merges isolated valid entries, counts changes, stores private cache and revalidates with ETag', async t => {
  const store = scratch(t)
  assert.equal(getCatalog(store).sourceStatus, 'builtin-only')
  const manifest = binaryTemplate()
  const refreshed = await refreshCatalog(store, {
    fetchImpl(url, options) {
      assert.equal(url, DEFAULT_STORE_CONFIG.registryUrl)
      assert.equal(options.redirect, 'manual')
      return response([manifest, { ...manifest, id: 'invalid', runtime: { wrapper: 'shell' } }, manifest], { etag: '"one"' })
    },
  })
  assert.equal(refreshed.sourceStatus, 'synced')
  assert.deepEqual([refreshed.added, refreshed.updated], [1, 0])
  assert.deepEqual(ids(refreshed), [['dsh', 'builtin'], ['files', 'remote']])
  const remote = refreshed.templates[1]
  assert.equal(remote.compatible, true)
  assert.deepEqual(remote.screenshots, manifest.screenshots)
  const cachePath = join(store.paths.state, 'store-cache.json')
  assert.equal(statSync(cachePath).mode & 0o777, 0o600)
  writeJson(cachePath, { ...readJson(cachePath), fetchedAt: '2026-01-01T00:00:00.000Z' })
  assert.equal(getCatalog(store).sourceStatus, 'cached')
  const unchanged = await refreshCatalog(store, {
    fetchImpl(_url, options) {
      assert.equal(options.headers['If-None-Match'], '"one"')
      return new Response(null, { status: 304 })
    },
  })
  assert.deepEqual(ids(unchanged), ids(refreshed))
  assert.deepEqual([unchanged.added, unchanged.updated], [0, 0])
  assert.notEqual(unchanged.fetchedAt, '2026-01-01T00:00:00.000Z')
  const changed = await refreshCatalog(store, { fetchImpl: () => response([binaryTemplate('files', '1.1.0')]) })
  assert.deepEqual([changed.added, changed.updated], [0, 1])
  assert.equal(changed.templates[1].defaultVersion, '1.1.0')
})

test('network or invalid index preserves cache; switching source uses built-ins until refreshed', async t => {
  const store = scratch(t)
  await refreshCatalog(store, { fetchImpl: () => response([binaryTemplate()]) })
  const before = getCatalog(store)
  for (const fetchImpl of [
    () => { throw new Error('offline') },
    () => response([{ schemaVersion: 1 }]),
    () => new Response(' '.repeat(2 * 1024 * 1024 + 1)),
  ]) {
    await assert.rejects(refreshCatalog(store, { fetchImpl }), { status: 502, code: 'STORE_REFRESH_FAILED' })
    assert.deepEqual(getCatalog(store), before)
  }
  store.update(({ config }) => { config.store.registryUrl = 'https://owner.github.io/fork/index.json' })
  assert.equal(getCatalog(store).sourceStatus, 'builtin-only')
  await assert.rejects(refreshCatalog(store, { fetchImpl: () => new Response(null, { status: 503 }) }), /刷新商店失败/)
  assert.deepEqual(ids(getCatalog(store)), [['dsh', 'builtin']])
})

test('tries a configured HTTPS mirror first and falls back to the original index', async t => {
  const store = scratch(t)
  store.update(({ config }) => { config.store.githubMirrorPrefix = 'https://mirror.test/github/' })
  const visited = []
  await refreshCatalog(store, {
    fetchImpl(url) {
      visited.push(url)
      return visited.length === 1 ? new Response(null, { status: 503 }) : response([binaryTemplate()])
    },
  })
  assert.deepEqual(visited, ['https://mirror.test/github/' + DEFAULT_STORE_CONFIG.registryUrl, DEFAULT_STORE_CONFIG.registryUrl])
})

test('in-flight refreshes share one request and stale settings cannot overwrite a fresh result', async t => {
  const store = scratch(t)
  let finish
  const options = { fetchImpl: () => new Promise(resolve => { finish = resolve }) }
  const pending = refreshCatalog(store, options)
  assert.equal(refreshCatalog(store, options), pending)
  store.update(({ config }) => { config.store.registryUrl = 'https://owner.github.io/new/index.json' })
  await refreshCatalog(store, { fetchImpl: () => response([binaryTemplate('current')]) })
  finish(response([binaryTemplate('old')]))
  await assert.rejects(pending, { code: 'STORE_CONFIG_CHANGED' })
  assert.deepEqual(ids(getCatalog(store)), [['dsh', 'builtin'], ['current', 'remote']])
})

test('invalid store URLs and mirror settings are rejected before persisting', t => {
  const store = scratch(t)
  for (const registryUrl of [
    'http://github.com/owner/store/index.json', 'https://github.com.invalid/index.json',
    'https://github.com@owner.example/index.json', 'https://github.com:444/index.json',
  ]) {
    assert.throws(() => store.update(({ config }) => { config.store.registryUrl = registryUrl }), /HTTPS|GitHub/)
  }
  for (const githubMirrorPrefix of [
    'http://mirror.test', 'https://127.0.0.1', 'https://[::1]', 'https://client.local',
    'https://mirror.test/path?token=value', 'https://mirror.test/#path',
  ]) assert.throws(() => validateStoreConfig({ ...DEFAULT_STORE_CONFIG, githubMirrorPrefix }))
  assert.deepEqual(store.config().store, DEFAULT_STORE_CONFIG)
})

test('remote templates enforce declarative fields, built-in auth and vetted DSH package identity', () => {
  assert.equal(validateTemplate(binaryTemplate(), { remote: true }).id, 'files')
  for (const mutate of [
    data => { data.id = 'custom' },
    data => { data.id = 'relay-system-config' },
    data => { data.runtime.argsTemplate = ['{{NO_TOKEN}}'] },
    data => { data.runtime.argsTemplate = ['bad\nline'] },
    data => { data.runtime.envTemplate = { LD_PRELOAD: 'unexpected' } },
    data => { data.runtime.postInstall = 'unexpected' },
    data => { data.runtime.readiness.path = 'https://other.example/' },
    data => { data.routing.authMode = 'app-native-only' },
    data => { data.routing.authMode = 'dsh-token-exchange' },
    data => { data.versions[0].strategies[0].url = 'https://other.example/binary' },
    data => { data.versions[0].strategies[0].binary = '/outside' },
    data => { data.versions[0].strategies[0].sha256 = 'A'.repeat(64) },
  ]) {
    const data = binaryTemplate()
    mutate(data)
    assert.throws(() => validateTemplate(data, { remote: true }), Error)
  }
  const [{ compatible: _compatibility, ...dsh }] = listTemplates()
  assert.equal(validateTemplate(dsh, { remote: true }).id, 'dsh')
  dsh.versions[0].strategies[0].url = 'https://registry.npmjs.org/other/-/other.tgz'
  assert.throws(() => validateTemplate(dsh, { remote: true }), /制品不匹配/)
})
