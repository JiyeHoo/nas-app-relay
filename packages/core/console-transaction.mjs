import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { privateDirectory } from './paths.mjs'
import { readJson, writeJson, processIdentity, withFileLock } from './atomic-fs.mjs'
import { readRelease } from './console-release.mjs'

export const activeConsolePhases = new Set(['downloading','verifying','staging','switching','recovering'])
export const owner = () => ({ pid:process.pid, identity:processIdentity() })
export const isOwnerAlive = record => !!record && processIdentity(record.pid) === record.identity

function dataPath(store, name) {
  return join(privateDirectory(join(store.paths.state,'self-update')),name + '.json')
}
function read(store, name) {
  try { return readJson(dataPath(store,name)) }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null }
}
export const readConsoleTransaction = store => read(store,'tx')
export const writeConsoleTransaction = (store, tx) => writeJson(dataPath(store,'tx'),tx)
export const readConsoleRuntime = store => read(store,'runtime')
export const writeConsoleRuntime = (store, value) => writeJson(dataPath(store,'runtime'),value)
export const readConsoleHistory = store => read(store,'history')
export const consoleUpdateBusy = store => activeConsolePhases.has(readConsoleTransaction(store)?.phase)

export function finishConsoleRelease(store, next, previous) {
  const current = readRelease(store.root,next)
  const last = readRelease(store.root,previous)
  const old = readConsoleHistory(store)
  const releases = [current,last,...(old?.releases ?? [])].filter(Boolean)
  const unique = [...new Map(releases.reverse().map(item => [item.target,item])).values()].reverse().slice(0,5)
  writeJson(dataPath(store,'history'),{ currentRelease:next, previousRelease:last?.target ?? null, releases:unique })
}

export function reserveConsoleUpdate(store, runner, tx) {
  withFileLock(store.paths.locks,'reserve',() => {
    if (consoleUpdateBusy(store)) throw problem(409,'SELF_UPDATE_IN_PROGRESS','应用中心已有更新任务')
    const appLocks = readdirSync(store.paths.locks).filter(name => /^app-[a-z][a-z0-9-]*\.json$/.test(name))
    if (appLocks.some(name => runner.currentLock(name.slice(4,-5)))) {
      throw problem(409,'TASK_IN_PROGRESS','请等安装、升级或迁移任务结束后再更新应用中心')
    }
    writeConsoleTransaction(store,tx)
  })
}

export function problem(status,code,message) {
  return Object.assign(new Error(message),{status,code})
}

export function managedByGateway() {
  return process.env.NAS_RELAY_GATEWAY_MANAGED === '1' && typeof process.send === 'function'
}

export function previousConsoleRelease(store, running) {
  const history = readConsoleHistory(store)
  if (!history || history.currentRelease !== running?.target || !history.previousRelease) return null
  return readRelease(store.root,history.previousRelease)
}

