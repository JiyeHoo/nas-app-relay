import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync, readlinkSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../packages/core/state-store.mjs'
import { createInstaller, downloadVerified, installDshWheel } from '../packages/core/installer.mjs'
import { createSupervisor, releaseCommand } from '../packages/core/runtime/process-supervisor.mjs'
import { writeJson } from '../packages/core/atomic-fs.mjs'
import { execFileSync } from 'node:child_process'
import { listTemplates } from '../packages/core/template-loader.mjs'

// This suite exercises the legacy system-volume layout in private temp roots.
process.env.NAS_RELAY_MOCK_MOUNTS='/dev/null'

async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'relay-installer-'))
  const store = createStore(root)
  store.update(({ config }) => { config.portRange = { min: 42110, max: 42130 } })
  const sup = createSupervisor(store)
  const fixture = readFileSync(new URL('./fixtures/fake-dsh.txt', import.meta.url), 'utf8')
  const controls = {}
  const installer = createInstaller(store, sup, {
    installPackage: async ({ staging, release }) => {
      if (controls.downloadFailure) throw new Error('测试下载失败')
      const bin = join(staging, 'node_modules/.bin')
      mkdirSync(bin, { recursive: true, mode: 0o700 })
      writeFileSync(join(bin, 'dsh'), fixture.replace('__VERSION__', release.version), { mode: 0o700 })
    },
    checkRoute: async app => {
      assert.ok(store.routes().apps.some(r => r.appId === app.id))
      if (controls.routeFailure) throw new Error('入口尚未发布')
    },
  })
  t.after(async () => { await sup.close(); rmSync(root, { recursive: true, force: true }) })
  return { root, store, sup, installer, controls }
}
const v1 = '0.2.2-rc.2', v2 = '0.2.2-rc.5'

test('install retry, upgrade failure, successful upgrade, rollback and uninstall preserve data', async t => {
  const { root, store, sup, installer, controls } = await setup(t)
  const dir = join(root, 'apps/dsh')
  controls.downloadFailure = true
  await assert.rejects(installer.execute('install', 'dsh'), /下载失败/)
  assert.equal(store.apps().length, 0)
  controls.downloadFailure = false
  const phases = []
  await installer.execute('install', 'dsh', {}, async name => phases.push(name))
  assert.deepEqual(phases, ['preflight', 'download', 'start', 'route'])
  assert.equal(store.apps().length, 1)
  assert.equal(sup.status('dsh').state, 'running')
  assert.equal(readlinkSync(join(dir, 'current')), 'releases/' + v1)
  const session = join(dir, 'home/session'), work = join(dir, 'workspace/note')
  writeFileSync(session, 'shared session')
  writeFileSync(work, 'keep')
  writeFileSync(join(dir, 'home/reject-version'), v2)
  await assert.rejects(installer.execute('upgrade', 'dsh', { version: v2 }), /已恢复/)
  assert.equal(store.apps()[0].currentVersion, v1)
  assert.equal(sup.status('dsh').state, 'running')
  rmSync(join(dir, 'home/reject-version'))
  controls.routeFailure = true
  await assert.rejects(installer.execute('upgrade', 'dsh', { version: v2 }), /入口尚未发布/)
  assert.equal(readlinkSync(join(dir, 'current')), 'releases/' + v1)
  controls.routeFailure = false
  await installer.execute('upgrade', 'dsh', { version: v2 })
  assert.deepEqual(store.apps()[0].previousVersions, [v1])
  await installer.execute('rollback', 'dsh')
  assert.equal(store.apps()[0].currentVersion, v1)
  assert.deepEqual(store.apps()[0].previousVersions, [v2])
  await assert.rejects(installer.execute('uninstall', 'dsh', { purgeData: true, confirmAppName: 'wrong' }), /应用名/)
  await installer.execute('uninstall', 'dsh')
  assert.equal(store.routes().apps.length, 0)
  assert.equal(sup.status('dsh').state, 'stopped')
  assert.equal(readFileSync(work, 'utf8'), 'keep')
  assert.equal(readFileSync(session, 'utf8'), 'shared session')
  assert.equal(existsSync(join(dir, 'releases')), false)
})

test('two named instances reserve different ports and recover interrupted publication', async t => {
  const { root, store, installer } = await setup(t)
  const [first, other] = await Promise.all(['first', 'other'].map(id => installer.execute('install', id)))
  assert.notEqual(first.runtime.port, other.runtime.port)
  const dir = join(root, 'apps/first')
  await installer.execute('upgrade', 'first', { version: v2 })
  writeJson(join(dir, '.relay-operation.json'), { operation: 'upgrade', version: v2, old: first, releaseExisted: false })
  installer.recover()
  assert.equal(store.apps().find(a => a.id === 'first').currentVersion, v1)
  assert.equal(readlinkSync(join(dir, 'current')), 'releases/' + v1)
  assert.equal(existsSync(join(dir, 'releases', v2)), false)
  assert.equal(store.apps().find(a => a.id === 'other').currentVersion, v1)
})

test('cancelling before the version switch removes only the newly staged release', async t => {
  const { root, store, sup, installer } = await setup(t)
  const dir = join(root, 'apps/dsh')
  await installer.execute('install', 'dsh')
  const work = join(dir, 'workspace/note')
  writeFileSync(work, 'keep')

  async function cancelBeforeSwitch() {
    const controller = new AbortController()
    const pid = sup.status('dsh').pid
    await assert.rejects(installer.execute('upgrade', 'dsh', { version: v2 }, name => {
      if (name === 'start') controller.abort()
    }, { signal: controller.signal, beginCommit() { assert.fail('cancelled upgrade began commit') } }), { name: 'AbortError' })
    assert.equal(readlinkSync(join(dir, 'current')), 'releases/' + v1)
    assert.equal(store.apps()[0].currentVersion, v1)
    assert.equal(sup.status('dsh').state, 'running')
    assert.equal(sup.status('dsh').pid, pid)
    assert.equal(readFileSync(work, 'utf8'), 'keep')
    assert.equal(existsSync(join(dir, '.relay-operation.json')), false)
  }

  await cancelBeforeSwitch()
  assert.equal(existsSync(join(dir, 'releases', v2)), false)
  await installer.execute('upgrade', 'dsh', { version: v2 })
  await installer.execute('rollback', 'dsh')
  await cancelBeforeSwitch()
  assert.equal(existsSync(join(dir, 'releases', v2)), true)
})

test('uninstall purge never deletes a granted external working directory', async t => {
  const { installer } = await setup(t)
  const external = mkdtempSync(join(tmpdir(), 'relay-granted-'))
  t.after(() => rmSync(external, { recursive: true, force: true }))
  writeFileSync(join(external, 'keep'), 'contents')
  const app = await installer.execute('install', 'other', { workspaceDir: external })
  await installer.execute('uninstall', 'other', { purgeData: true, confirmAppName: app.name })
  assert.equal(readFileSync(join(external, 'keep'), 'utf8'), 'contents')
})

test('wheel command survives venv relocation and manifests carry two verified npm versions', t => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-wheel-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const staging = join(dir, 'staging'), release = join(dir, 'release')
  try { execFileSync('python3', ['--version'], { stdio: 'ignore' }) }
  catch { return t.skip('设备未安装 Python') }
  execFileSync('python3', ['-m', 'venv', '--without-pip', staging])
  writeFileSync(join(staging, 'bin/dsh'), '#!' + join(staging, 'bin/python') + '\nprint("relocated", end="")')
  renameSync(staging, release)
  const entry = releaseCommand(release, 'python-wheel')
  assert.equal(execFileSync(entry.command, entry.args, { encoding: 'utf8' }), 'relocated')
  const template = listTemplates().find(t => t.id === 'dsh')
  for (const version of [v1, v2]) assert.match(template.versions.find(v => v.version === version).strategies[0].sha256, /^[a-f0-9]{64}$/)
})

test('a corrupted downloaded archive is rejected before any package manager invocation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-integrity-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const strategy = listTemplates().find(t => t.id === 'dsh').versions[0].strategies[0]
  await assert.rejects(downloadVerified(strategy, dir, async () => new Response('damaged')), /SHA-256/)
})

test('uninstall retry after registry removal respects instance identity and original purge receipt', async t => {
  const { installer, store, sup } = await setup(t)
  const app = await installer.execute('install', 'dsh')
  const dir = join(store.paths.apps, 'dsh')
  writeFileSync(join(dir, 'home/keep'), 'saved')
  await sup.stop(app.id)
  writeJson(join(dir, '.relay-operation.json'), { operation: 'uninstall', purge: false, instanceCreatedAt: app.createdAt })
  store.update(draft => { draft.apps = [] })
  assert.equal(installer.canResumeUninstall('dsh', 'wrong'), false)
  await assert.rejects(installer.execute('uninstall', 'dsh', { instanceCreatedAt: 'wrong' }))
  assert.equal(installer.canResumeUninstall('dsh', app.createdAt), true)
  await installer.execute('uninstall', 'dsh', { instanceCreatedAt: app.createdAt, purgeData: true })
  assert.equal(existsSync(join(dir, 'releases')), false)
  assert.equal(readFileSync(join(dir, 'home/keep'), 'utf8'), 'saved')
  assert.equal(installer.canResumeUninstall('dsh', app.createdAt), false)
})

test('private no-pip wheel install preserves helpers, launch argv and relocation', async t => {
  try { execFileSync('python3', ['--version'], { stdio: 'ignore' }) } catch { return t.skip('测试需要 Python 3') }
  const dir = mkdtempSync(join(tmpdir(), 'relay-private-wheel-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const wheel = join(dir, 'fixture.whl'), staging = join(dir, 'install staging'), release = join(dir, 'live release')
  mkdirSync(staging, {mode:0o700})
  execFileSync('python3', ['-c', `
import sys, zipfile
dist='deepseek_harness_runtime_bin-0.2.2rc2.dist-info/'
module='deepseek_harness_runtime/'
with zipfile.ZipFile(sys.argv[1],'w') as z:
 z.writestr(dist+'METADATA','Name: deepseek-harness-runtime-bin\\nVersion: 0.2.2rc2\\n')
 z.writestr(dist+'WHEEL','Root-Is-Purelib: false\\nTag: py3-none-manylinux_2_28_aarch64\\n')
 z.writestr(dist+'entry_points.txt','[console_scripts]\\ndsh = deepseek_harness_runtime:main\\n')
 z.writestr(module+'__init__.py','import sys\\ndef main(): print(" ".join(sys.argv[1:]))\\n')
 for suffix in ['', '-rg']:
  i=zipfile.ZipInfo(module+'runtime/deepseek-harness-sdk-runtime-linux-arm64'+suffix)
  i.external_attr=0o100755 << 16
  z.writestr(i,'fixture')
`, wheel])
  await installDshWheel(staging,wheel,'0.2.2rc2')
  renameSync(staging,release)
  const entry=releaseCommand(release,'python-wheel')
  assert.equal(execFileSync(entry.command,[...entry.args,'--profile','web','--help'],{encoding:'utf8'}).trim(),'--profile web --help')
  assert.equal(execFileSync(join(release,'bin/dsh'),['--no-open'],{encoding:'utf8'}).trim(),'--no-open')
  execFileSync(entry.command,['-I','-c',`
import os,pathlib,deepseek_harness_runtime as d,importlib.util
assert importlib.util.find_spec("pip") is None
assert os.access(pathlib.Path(d.__file__).parent / 'runtime/deepseek-harness-sdk-runtime-linux-arm64-rg', os.X_OK)`])
  const unsafe = join(dir,'unsafe'), escaped = join(dir,'should-never-exist')
  mkdirSync(unsafe,{mode:0o700})
  execFileSync('python3',['-c',`import zipfile,sys
with zipfile.ZipFile(sys.argv[1],'a') as z:z.writestr('deepseek_harness_runtime/../../../../../../should-never-exist','x')`,wheel])
  await assert.rejects(installDshWheel(unsafe,wheel,'0.2.2rc2'), /非预期路径/)
  assert.equal(existsSync(escaped),false)
})
