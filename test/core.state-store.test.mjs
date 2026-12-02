import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync, chmodSync, symlinkSync, readFileSync, mkdirSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createStore } from '../packages/core/state-store.mjs'
import { validateRoutes } from '../packages/core/route-publisher.mjs'
import { readPrivate, writePrivate, writeJson, processIdentity, withFileLock } from '../packages/core/atomic-fs.mjs'

const exec = promisify(execFile)
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'nas-relay-state-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
function app(id = 'notes') {
  return { id, name: id, managementMode: 'relay-only', runtime: { bindHost: '127.0.0.1', port: 3088 },
    routing: { slug: id, mountPath: '/openclaw/apps/' + id, authMode: 'relay-gateway-session',
      stripPrefix: true, websocketPaths: [], enabledChannels: { lan: true, mobile: false } } }
}

test('private initialization is repeatable, publishes monotonically and preserves settings', t => {
  const root = scratch(t)
  const store = createStore(root, { lanOrigin: 'http://nas.test:8080' })
  const initial = store.routes(), key = store.key('relay-session')
  for (const path of ['state/config.json', 'state/apps.json', 'state/routes.json', 'state/secrets/relay-session.key']) {
    assert.equal(statSync(join(root, path)).mode & 0o777, 0o600)
  }
  assert.equal(createStore(root, { lanOrigin: 'http://other.test' }).routes().revision, initial.revision)
  store.update(({ apps }) => apps.push(app(), { ...app('legacy'), managementMode: 'external-readonly' }))
  const next = createStore(root)
  assert.equal(next.key('relay-session'), key)
  assert.equal(next.config().channels.lan.origin, 'http://nas.test:8080')
  assert.deepEqual(next.routes().apps.map(r => r.appId), ['notes'])
  assert.equal(next.routes().revision, initial.revision + 1)
  assert.equal(next.apps().length, 2)
  assert.throws(() => next.key('../another'))
})

test('invalid update leaves registry, route snapshot and revision unchanged', t => {
  const store = createStore(scratch(t))
  store.update(({ apps }) => apps.push(app()))
  const before = store.routes()
  for (const mutate of [
    item => { item.runtime.bindHost = 'example.test' }, item => { item.runtime.port = 443 },
    item => { item.runtime.port = store.config().daemon.port }, item => { item.routing.mountPath = '/openclaw/console' },
    item => { item.routing.websocketPaths = ['/a/../b'] }, item => { item.routing.slug = '../notes' },
  ]) {
    assert.throws(() => store.update(({ apps }) => mutate(apps[0])))
    assert.deepEqual(store.routes(), before)
    assert.deepEqual(store.apps(), [app()])
  }
  assert.throws(() => store.update(({ apps }) => apps.push(app())))
  assert.throws(() => validateRoutes({ ...before, apps: [{ ...before.apps[0], enabledChannels: { lan: true } }] }))
})

test('a pending multi-file update rolls forward on restart before serving reads', t => {
  const root = scratch(t), store = createStore(root)
  const config = store.config()
  store.update(({ apps }) => apps.push(app()))
  const registry = JSON.parse(readPrivate(join(root, 'state/apps.json')))
  writeJson(join(root, 'state/pending.json'), { config, registry, routes: store.routes() })
  writeJson(join(root, 'state/apps.json'), { schemaVersion: 1, apps: [] })
  writeJson(join(root, 'state/routes.json'), {})
  assert.equal(createStore(root).routes().revision, registry.revision)
  assert.deepEqual(store.apps(), [app()])
  writePrivate(join(root, 'state/routes.json'), '{')
  assert.equal(createStore(root).routes().revision, registry.revision + 1)
  writePrivate(join(root, 'state/routes.json'), '{')
  store.update(({ apps }) => { apps[0].routing.enabledChannels.mobile = true })
  assert.equal(store.routes().revision, registry.revision + 2)
  assert.equal(store.routes().apps[0].enabledChannels.mobile, true)
})

test('rejects wrong permissions and symbolic links without modifying target', t => {
  const root = scratch(t)
  const file = join(root, 'value'), alias = join(root, 'alias')
  writePrivate(file, 'original')
  symlinkSync(file, alias)
  assert.throws(() => readPrivate(alias))
  assert.throws(() => writePrivate(alias, 'replacement'))
  assert.equal(readFileSync(file, 'utf8'), 'original')
  chmodSync(file, 0o644)
  assert.throws(() => readPrivate(file))
  mkdirSync(join(root, 'other'), { mode: 0o700 })
  symlinkSync(join(root, 'other'), join(root, 'state'))
  assert.throws(() => createStore(root))
})

test('independent CLI processes serialize transactions without losing updates', async t => {
  const root = scratch(t), store = createStore(root)
  const moduleURL = new URL('../packages/core/state-store.mjs', import.meta.url)
  const program = `import {createStore} from ${JSON.stringify(moduleURL.href)};
    const store=createStore(process.argv[1]);
    for(let i=0;i<3;i++) store.update(({config})=>{config.counter=(config.counter??0)+1})`
  await Promise.all(Array.from({ length: 5 }, () => exec(process.execPath, ['--input-type=module', '-e', program, root])))
  assert.equal(store.config().counter, 15)
  assert.equal(store.routes().revision, 1)
})

test('updating verification does not republish or invalidate the checked snapshot', t => {
  const root = scratch(t), store = createStore(root)
  store.update(({ apps }) => apps.push(app()))
  const before = store.routes(), path = join(root, 'state/routes.json'), inode = statSync(path).ino
  store.update(({ apps }) => { apps[0].verification = { lastRouteCheck: { revision: before.revision } } })
  const next = createStore(root)
  assert.deepEqual(next.routes(), before)
  assert.equal(statSync(path).ino, inode)
  assert.equal(next.apps()[0].verification.lastRouteCheck.revision, before.revision)
  next.update(({ apps }) => { apps[0].routing.enabledChannels.lan = false })
  assert.equal(next.routes().revision, before.revision + 1)
})

test('a lock left behind by a prior process with the same PID is reaped', t => {
  const store = createStore(scratch(t)), stamp = processIdentity()
  assert.ok(stamp)
  assert.equal(processIdentity(process.pid), stamp)
  const path = join(store.paths.locks, 'test.lock.' + process.pid + '.previous-boot-and-process.test-ticket')
  writePrivate(path, '1')
  let entered = false
  withFileLock(store.paths.locks, 'test', () => { entered = true }, 200)
  assert.ok(entered)
  assert.throws(() => readPrivate(path), { code: 'ENOENT' })
})
