import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createSupervisor, desiredTrustedHosts } from '../packages/core/runtime/process-supervisor.mjs'
import { createStore } from '../packages/core/state-store.mjs'
import { readPrivate } from '../packages/core/atomic-fs.mjs'
import { createServer } from 'node:net'

async function setup(t) {
  const s = createServer()
  s.listen(0, '127.0.0.1')
  await once(s, 'listening')
  const port = s.address().port
  await new Promise(resolve => s.close(resolve))
  const root = mkdtempSync(join(tmpdir(), 'relay-supervise-'))
  const store = createStore(root)
  const appDir = join(root, 'apps/dsh'), bin = join(appDir, 'releases/fixed/node_modules/.bin')
  mkdirSync(bin, { recursive: true, mode: 0o700 })
  const launcher = join(bin, 'dsh')
  copyFileSync(new URL('./fixtures/fake-dsh.txt', import.meta.url), launcher)
  chmodSync(launcher, 0o700)
  symlinkSync('releases/fixed', join(appDir, 'current'))
  const homeDir = join(appDir, 'home'), workspaceDir = join(appDir, 'workspace')
  for (const path of [homeDir, workspaceDir]) mkdirSync(path, { mode: 0o700 })
  const app = { id: 'dsh', name: 'DSH', managementMode: 'managed', autoStart: true, createdAt: new Date().toISOString(), installStrategy: 'npm', desiredState: 'running',
    runtime: { bindHost: '127.0.0.1', port, homeDir, workspaceDir, launchTokenFile: join(appDir, 'run/dsh-launch.token') },
    routing: { mountPath: '/openclaw/apps/dsh', slug: 'dsh', stripPrefix: true, authMode: 'dsh-token-exchange',
      enabledChannels: { lan: true, mobile: false }, websocketPaths: [] } }
  store.update(({ apps }) => apps.push(app))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { store, app }
}

async function until(predicate, timeout = 6000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (await predicate()) return; await delay(30) }
  assert.fail('等待进程状态变化超时')
}
function alive(pid) {
  try { process.kill(pid, 0); return true }
  catch (err) { if (err.code === 'ESRCH') return false; throw err }
}

test('managed process announces private token, logs redact secrets and restarts with channel hosts', async t => {
  const { store, app } = await setup(t), sup = createSupervisor(store)
  try {
    const first = await sup.start(app)
    assert.equal(first.state, 'running')
    assert.deepEqual(first.activeTrustedHosts, desiredTrustedHosts(app, store.config()))
    assert.equal(readPrivate(app.runtime.launchTokenFile).trim().length, 43)
    const output = sup.logs('dsh').join('\n')
    assert.match(output, /redacted/)
    assert.doesNotMatch(output, /SECRET_TEST_VALUE|q{43}/)
    assert.equal(statSync(join(store.paths.apps, 'dsh/logs/runtime.log')).mode & 0o777, 0o600)
    await sup.stop(app.id)
    app.routing.enabledChannels.mobile = true
    const next = await sup.start(app)
    assert.ok(next.activeTrustedHosts.includes('127.0.0.1:5050'))
    assert.notEqual(first.pid, next.pid)
  } finally { await sup.close() }
})

test('unexpected exits back off, stop after a crash loop and can be manually restarted', async t => {
  const { store, app } = await setup(t), sup = createSupervisor(store, { retryDelays: [80], maxLogBytes: 48 })
  try {
    await sup.start(app)
    for (let i = 0; i < 5; i++) {
      await until(() => sup.status(app.id).state === 'running' && sup.status(app.id).restartCount === i)
      await (await fetch(`http://127.0.0.1:${app.runtime.port}/crash`)).body.cancel()
    }
    await until(() => sup.status(app.id).state === 'crashed')
    await delay(200)
    assert.equal(sup.status(app.id).restartCount, 4)
    assert.ok(sup.logs(app.id).length > 0)
    assert.equal((await sup.start(app)).state, 'running')
  } finally { await sup.close() }
})

test('daemon SIGKILL closes IPC and removes its own running DSH child', async t => {
  const { store, app } = await setup(t)
  const supervisor = new URL('../packages/core/runtime/process-supervisor.mjs', import.meta.url).href
  const state = new URL('../packages/core/state-store.mjs', import.meta.url).href
  const program = `import {createStore} from ${JSON.stringify(state)};
    import {createSupervisor} from ${JSON.stringify(supervisor)};
    const store=createStore(process.argv[1]); const sup=createSupervisor(store);
    process.send(await sup.start(store.apps()[0]));`
  const parent = fork('--eval', [program, store.root], { execArgv: ['--input-type=module'], silent: true })
  try {
    const [status] = await once(parent, 'message')
    const pid = Number(readFileSync(join(app.runtime.homeDir, 'test-child.pid'), 'utf8'))
    assert.ok(alive(pid))
    const exit = once(parent, 'exit')
    parent.kill('SIGKILL')
    await exit
    await until(() => !alive(pid) && !alive(status.pid))
  } finally { if (parent.exitCode === null && !parent.signalCode) parent.kill('SIGKILL') }
})

test('a persisted auto-start app retries a failed first readiness attempt after daemon recovery', async t => {
  const { store, app } = await setup(t)
  const supervisor = createSupervisor(store, { retryDelays: [200, 400] })
  const gate = join(app.runtime.homeDir, 'reject-version')
  try {
    writeFileSync(gate, '__VERSION__')
    await supervisor.restore(app)
    assert.equal(supervisor.status(app.id).state, 'crashed')
    assert.equal(supervisor.status(app.id).restartCount, 0)
    rmSync(gate)
    await until(() => supervisor.status(app.id).state === 'running')
    assert.equal(supervisor.status(app.id).restartCount, 1)
  } finally { await supervisor.close() }
})

test('stop, unregister and desired state changes cancel queued cold-start retries', async t => {
  for (const action of ['stop', 'unregister', 'disable']) await t.test(action, async sub => {
    const { store, app } = await setup(sub)
    const supervisor = createSupervisor(store, { retryDelays: [500] })
    const gate = join(app.runtime.homeDir, 'reject-version')
    try {
      writeFileSync(gate, '__VERSION__')
      await supervisor.restore(app)
      if (action === 'stop') await supervisor.stop(app.id)
      else store.update(draft => {
        if (action === 'unregister') draft.apps = []
        else draft.apps[0].desiredState = 'stopped'
      })
      rmSync(gate)
      await delay(750)
      assert.equal(supervisor.status(app.id).pid, null)
      assert.equal(existsSync(join(app.runtime.homeDir,'test-child.pid')), false)
    } finally { await supervisor.close() }
  })
})

test('cold recovery has a finite retry budget and ordinary starts retain synchronous failure', async t => {
  const { store, app } = await setup(t)
  const supervisor = createSupervisor(store, {retryDelays:[50, 80]})
  const gate = join(app.runtime.homeDir, 'reject-version')
  try {
    writeFileSync(gate, '__VERSION__')
    await assert.rejects(supervisor.start(app))
    await delay(200)
    assert.equal(supervisor.status(app.id).restartCount,0)
    await supervisor.restore(app)
    await until(() => supervisor.status(app.id).state === 'crashed' && supervisor.status(app.id).restartCount === 2)
    rmSync(gate)
    await delay(250)
    assert.equal(supervisor.status(app.id).state,'crashed')
    assert.equal((await supervisor.start(app)).state,'running')
  } finally { await supervisor.close() }
})
