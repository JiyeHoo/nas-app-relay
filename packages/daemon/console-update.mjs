import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareConsoleVersions, consoleDigest, stableVersion } from '../core/console-manifest.mjs'
import { getConsoleCatalog, refreshCatalog } from '../core/store-registry.mjs'
import { prepareConsoleArchive } from '../core/console-archive.mjs'
import { currentRelease, readRelease } from '../core/console-release.mjs'
import { activeConsolePhases, isOwnerAlive, managedByGateway, owner, previousConsoleRelease, problem,
  readConsoleTransaction, reserveConsoleUpdate, writeConsoleTransaction, writeConsoleRuntime } from '../core/console-transaction.mjs'
import { redactSecret } from '../core/redact.mjs'

const pkg = JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8'))
const watchdog = fileURLToPath(new URL('./console-watchdog.mjs',import.meta.url))

export function createConsoleUpdate(store, runner, {fetchImpl} = {}) {
  const runtimePath = fileURLToPath(new URL('../..',import.meta.url)).replace(/\/$/,'')
  const relativeTarget = runtimePath.startsWith(store.root + '/') ? runtimePath.slice(store.root.length+1) : null
  const running = readRelease(store.root,relativeTarget) ?? {version:pkg.version, target:null}
  const supervised = managedByGateway()
  let loadedPluginHash, checking, checkError, timer

  function status(pluginHash) {
    if (consoleDigest(pluginHash)) loadedPluginHash=pluginHash
    const { manifest, fetchedAt } = getConsoleCatalog(store)
    const config = store.config()
    const entry = manifest?.releases.find(release=>release.version === manifest.channels.stable)
    const candidate = entry && compareConsoleVersions(entry.version,running.version) > 0 ? entry : null
    const tx = readConsoleTransaction(store)
    const previous = previousConsoleRelease(store,running)
    const pluginAligned = loadedPluginHash ? loadedPluginHash === running.pluginHash :
      tx?.toRelease === running.target && tx.pluginChanged ? false : null
    return { version:running.version, releaseHash:running.releaseHash, managedByGateway:supervised, pluginAligned,
      previous:previous && { version:previous.version, releaseHash:previous.releaseHash },
      tx:tx && {txId:tx.id,phase:tx.phase,fromVersion:tx.fromVersion,toVersion:tx.toVersion,
        pluginChanged:tx.pluginChanged,error:tx.error,startedAt:tx.startedAt,finishedAt:tx.finishedAt},
      checking:!!checking, checkError, fetchedAt, mirror:!!config.store.githubMirrorPrefix, config:config.selfUpdate,
      busy:runner.pending.size > 0, candidate:candidate && {
        ...candidate, pluginChanged:candidate.pluginHash !== running.pluginHash,
        compatible:compareConsoleVersions(process.versions.node,candidate.minNodeVersion) >= 0,
      } }
  }

  async function check(force = false) {
    const { checkIntervalHours, checkEnabled } = store.config().selfUpdate
    const { fetchedAt } = getConsoleCatalog(store)
    if (!force && (!checkEnabled || (fetchedAt && Date.now()-Date.parse(fetchedAt) < checkIntervalHours * 3600000))) return status()
    if (!checking) {
      checkError=undefined
      checking=refreshCatalog(store,{official:true,fetchImpl}).catch(()=>{
        checkError='无法连接官方 GitHub 索引。可稍后检查，或使用官方离线包。'
      }).finally(()=>{checking=undefined})
    }
    await checking
    return status()
  }

  function configure(input) {
    if (input.autoInstall === true) throw problem(400,'AUTO_INSTALL_DISABLED','当前仅支持手动确认更新')
    if (Object.keys(input).some(key=>!['checkEnabled','skippedVersion','autoInstall'].includes(key)) ||
        ('autoInstall' in input && input.autoInstall !== false) ||
        ('checkEnabled' in input && typeof input.checkEnabled !== 'boolean') ||
        ('skippedVersion' in input && input.skippedVersion !== '' && !stableVersion(input.skippedVersion))) {
      throw problem(400,'INVALID_UPDATE_SETTINGS','应用中心更新设置无效')
    }
    store.update(({config})=>Object.assign(config.selfUpdate,input))
    return status()
  }

  function start(action, body) {
    if (body.confirmRestart !== true) throw problem(400,'CONFIRM_RESTART','请确认更新会暂时断开控制台与托管应用')
    if (!running.target || currentRelease(store.root) !== running.target) throw problem(409,'DEPLOYMENT_NOT_READY','请先从安装目录启动应用中心')
    const rollback = action === 'rollback'
    const offline = !rollback && typeof body.sourcePath === 'string'
    const keys = rollback ? ['targetRelease','confirmRestart'] : offline ?
      ['sourcePath','sha256','confirmRestart'] : ['version','confirmRestart']
    if (Object.keys(body).some(key=>!keys.includes(key))) throw problem(400,'INVALID_UPDATE_INPUT','更新参数无效')
    const previous = rollback && previousConsoleRelease(store,running)
    const candidate = !rollback && !offline && status().candidate
    if (rollback && (!previous || body.targetRelease !== previous.releaseHash)) throw problem(409,'ROLLBACK_UNAVAILABLE','上一版已变更，请刷新后重试')
    if (!rollback && !offline && (!candidate?.compatible || candidate.version !== body.version))
      throw problem(409,'UPDATE_UNAVAILABLE','可用版本已变更或当前 Node.js 不兼容，请重新检查')
    const tx = {id:randomUUID(), action, phase:rollback?'staging':'downloading',
      fromVersion:running.version,fromRelease:running.target,toVersion:previous?.version || candidate?.version,
      managedByGateway:supervised, startedAt:new Date().toISOString(), owner:owner() }
    reserveConsoleUpdate(store,runner,tx)
    function update(phase, toVersion) {
      Object.assign(tx,{phase,...(toVersion && {toVersion})})
      writeConsoleTransaction(store,tx)
    }
    void (async()=>{
      try {
        const release = rollback ? readRelease(store.root,previous.target,{verify:true}) :
          await prepareConsoleArchive(store,running,{entry:candidate,sourcePath:body.sourcePath,sha256:body.sha256,fetchImpl,onPhase:update})
        Object.assign(tx,{toRelease:release.target,toVersion:release.version,pluginChanged:release.pluginHash !== running.pluginHash})
        writeConsoleTransaction(store,tx)
        const child=spawn(process.execPath,[watchdog,store.root,tx.id],{detached:true,stdio:'ignore',cwd:store.root})
        await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)})
        child.unref()
      } catch (error) {
        Object.assign(tx,{phase:'failed',error:redactSecret(error.message).slice(0,240),finishedAt:new Date().toISOString()})
        writeConsoleTransaction(store,tx)
      }
    })()
    return {txId:tx.id,phase:tx.phase}
  }

  function startup() {
    const tx = readConsoleTransaction(store)
    if (activeConsolePhases.has(tx?.phase) && !isOwnerAlive(tx.owner)) {
      if (tx.toRelease && tx.toRelease === currentRelease(store.root)) {
        const child = spawn(process.execPath,[watchdog,store.root,tx.id],{detached:true,stdio:'ignore',cwd:store.root})
        child.on('error',()=>{})
        child.unref()
      } else {
        writeConsoleTransaction(store,{...tx,phase:'failed',error:'上次更新中断，可重新发起',finishedAt:new Date().toISOString()})
      }
    }
    writeConsoleRuntime(store,{...owner(), target:running.target, version:running.version})
    timer=setTimeout(()=>{
      void check()
      timer=setInterval(()=>void check(),3600000).unref()
    },2500).unref()
  }
  function restarting() {
    const tx=readConsoleTransaction(store)
    return isOwnerAlive(tx?.owner) && ((tx.phase==='switching' && tx.fromRelease===running.target) ||
      (tx.phase==='recovering' && tx.toRelease===running.target))
  }
  return {status,check,configure,start,startup,restarting,close:()=>clearTimeout(timer)}
}
