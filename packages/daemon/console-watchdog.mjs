import { spawn } from 'node:child_process'
import { connect } from 'node:net'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { configLockTimeoutMs, restorePluginBackup, updateOpenClawPlugin } from '../core/openclaw-config.mjs'
import { withFileLock } from '../core/atomic-fs.mjs'
import { currentRelease, readRelease, replaceCurrent } from '../core/console-release.mjs'
import { compareConsoleVersions } from '../core/console-manifest.mjs'
import { createStore } from '../core/state-store.mjs'
import { finishConsoleRelease, isOwnerAlive, owner, readConsoleRuntime,
  readConsoleTransaction, writeConsoleTransaction } from '../core/console-transaction.mjs'
import { redactSecret } from '../core/redact.mjs'

const [root,id] = process.argv.slice(2)
const store = createStore(root)
const port = store.config().daemon.port
const local = 'http://127.0.0.1:' + port
const headers = { 'X-Relay-Bridge-Secret':store.key('internal-bridge') }
const locked = fn => withFileLock(store.paths.locks,'install-console',fn,configLockTimeoutMs+10000)
const deadlineMs = 30000
let tx

function update(values) {
  Object.assign(tx,values)
  writeConsoleTransaction(store,tx)
}

async function ready(target) {
  const release = readRelease(root,target)
  if (!release || currentRelease(root) !== target) return false
  try {
    const response = await fetch(local + '/api/v1/system/self-update/status',{headers,signal:AbortSignal.timeout(1300)})
    if (response.ok) return (await response.json()).releaseHash === release.releaseHash
    await response.body?.cancel()
    if (response.status !== 404 || compareConsoleVersions(release.version,'3.3.0') >= 0) return false
    // The one-time migration can retain a release that predates the version endpoint.
    const legacy = await fetch(local + '/api/v1/apps',{headers,signal:AbortSignal.timeout(1300)})
    await legacy.body?.cancel()
    return legacy.ok
  } catch { return false }
}

function listening() {
  return new Promise(resolve=>{
    const socket=connect(port,'127.0.0.1')
    socket.setTimeout(700,()=>socket.destroy())
    socket.once('connect',()=>{resolve(true);socket.destroy()})
    socket.once('error',()=>resolve(false))
    socket.once('close',()=>resolve(false))
  })
}

async function stopRuntime(target, expected = readConsoleRuntime(store)) {
  if (expected?.target !== target || !isOwnerAlive(expected)) return
  try { process.kill(expected.pid,'SIGTERM') } catch (error) { if (error.code === 'ESRCH') return; throw error }
  for (let i=0;i<32 && isOwnerAlive(expected);i++) await delay(250)
  if (isOwnerAlive(expected)) {
    try { process.kill(expected.pid,'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
}

async function waitFor(target, managed) {
  const start=Date.now()
  let spawned=false
  while (Date.now()-start < deadlineMs) {
    if (await ready(target)) return true
    if (!spawned && !managed && Date.now()-start > 3000 && !await listening()) {
      spawned=true
      const child=spawn(process.execPath,[join(root,'current','packages/daemon/main.mjs')],{
        cwd:root,env:{...process.env,NAS_RELAY_ROOT:root,NAS_RELAY_GATEWAY_MANAGED:'0'},detached:true,stdio:'ignore',
      })
      child.on('error',()=>{})
      child.unref()
    }
    await delay(350)
  }
  return false
}

async function restore(error) {
  const message=redactSecret(error.message).slice(0,240)
  update({phase:'recovering',error:message})
  try {
    const current=currentRelease(root)
    if (current === tx.toRelease) {
      locked(()=>{
        replaceCurrent(root,tx.fromRelease)
        if (tx.openclawReceipt) restorePluginBackup(root,tx.openclawReceipt)
      })
      await stopRuntime(tx.toRelease)
    }
    const recovered=await waitFor(tx.fromRelease,tx.managedByGateway)
    update({phase:recovered ? 'rolled_back' : 'recovery_failed',
      error:recovered ? message : '已恢复旧版安装路径，服务尚未就绪。请按原方式重载 OpenClaw 或独立守护进程。',
      finishedAt:new Date().toISOString()})
  } catch {
    update({phase:'recovery_failed',error:'OpenClaw 配置有并发修改或恢复失败，请核对配置备份后按原方式恢复服务。',
      finishedAt:new Date().toISOString()})
  }
}

async function run() {
  let proceed=false, restart=false, previousRuntime
  try {
    locked(()=>{
      tx=readConsoleTransaction(store)
      if (tx?.id !== id || !['staging','switching','recovering'].includes(tx.phase) || !tx.toRelease) return
      if (tx.phase !== 'staging' && isOwnerAlive(tx.owner)) return
      const current=currentRelease(root)
      if (current !== tx.fromRelease && current !== tx.toRelease) throw Error('安装路径已变化，请重新检查')
      proceed=true
      if (tx.phase === 'recovering') { update({owner:owner()}); return }
      previousRuntime=readConsoleRuntime(store)
      update({phase:'switching',owner:owner()})
      if (current === tx.toRelease) { restart=previousRuntime?.target === tx.fromRelease; return }
      replaceCurrent(root,tx.toRelease)
      const configPath=store.config().openclaw.configPath
      if (tx.pluginChanged && existsSync(configPath)) {
        updateOpenClawPlugin({root,configPath,releaseDir:join(root,tx.toRelease),onValidated:receipt=>update({openclawReceipt:receipt})})
      }
      restart=true
    })
    if (!proceed) return
    if (tx.phase === 'recovering') return restore(new Error(tx.error))
    if (restart) await stopRuntime(tx.fromRelease,previousRuntime)
    if (!await waitFor(tx.toRelease,tx.managedByGateway)) throw Error('新版控制台在 30 秒内未就绪')
    locked(()=>finishConsoleRelease(store,tx.toRelease,tx.fromRelease))
    update({phase:'succeeded',finishedAt:new Date().toISOString()})
  } catch (error) {
    if (proceed) await restore(error)
  }
}
await run()
