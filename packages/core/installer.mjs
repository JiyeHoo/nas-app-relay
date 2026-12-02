import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import {
  accessSync, constants as F, existsSync, lstatSync, mkdtempSync, readdirSync,
  realpathSync, readFileSync, renameSync, rmSync, statfsSync, symlinkSync, createWriteStream,
} from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { createServer } from 'node:net'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { readJson, writeJson, syncDirectory } from './atomic-fs.mjs'
import { privateDirectory, validId } from './paths.mjs'
import { materializeCachedArtifact, selectedCache } from './artifact-cache.mjs'
import { listTemplates, supportsStrategy } from './template-loader.mjs'
import { releaseCommand, desiredTrustedHosts } from './runtime/process-supervisor.mjs'
import { redactSecret } from './redact.mjs'
import { formatBytes } from '../ui/js/storage.js'
import {dataSelection, prepareWorkspace, purgeWorkspace, removePrivateAppChild} from './storage.mjs'
import {recoverWorkspaceCopies} from './workspace-copy.mjs'
import {grantWorkspace,enrollExistingGrants} from './granted-workspace.mjs'

const conflict = message => Object.assign(new Error(message), { status: 409 })
const remove = path => rmSync(path, { recursive: true, force: true })

async function command(program, args, cwd, env = process.env, timeout = 600000) {
  // Package managers and their build scripts must also stop on daemon death.
  // The same IPC guard used for DSH owns their process group.
  const worker = fork(new URL('./runtime/dsh-launcher.mjs', import.meta.url), [], {
    execArgv: [], detached: true, cwd, env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  })
  let stderr = '', timedOut = false
  worker.stderr.setEncoding('utf8')
  worker.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8192) })
  const timer = setTimeout(() => { timedOut = true; worker.kill('SIGTERM') }, timeout)
  try {
    const finished = once(worker, 'close')
    if (worker.connected) worker.send({ command: program, args }, () => {})
    const [code, signal] = await finished
    if (code !== 0 || timedOut) {
      const detail = timedOut ? '已超时' : stderr.trim().split('\n').slice(-5).join('\n') || String(signal ?? code)
      throw new Error(basename(program) + ' 执行失败：' + redactSecret(detail))
    }
  } finally { clearTimeout(timer) }
}

export async function downloadVerified(strategy, dir, fetchArtifact = fetch) {
  const response = await fetchArtifact(strategy.url, { redirect: 'error', signal: AbortSignal.timeout(300000) })
  if (!response.ok) throw new Error(`官方制品下载失败（HTTP ${response.status}）`)
  const file = join(dir, basename(new URL(strategy.url).pathname))
  const hash = createHash('sha256')
  let size = 0
  const meter = new Transform({ transform(chunk, _, callback) {
    size += chunk.length
    if (size > 384 * 1024 * 1024) return callback(new Error('制品超过大小限制'))
    hash.update(chunk)
    callback(null, chunk)
  } })
  await pipeline(response.body, meter, createWriteStream(file, { flags: 'wx', mode: 0o600 }))
  if (hash.digest('hex') !== strategy.sha256) throw new Error('官方制品 SHA-256 校验失败')
  return file
}

export async function installDshWheel(staging, file, version) {
  const helper = fileURLToPath(new URL('./runtime/install-dsh-wheel.py', import.meta.url))
  await command('python3', ['-I', '-m', 'venv', '--without-pip', staging], staging)
  await command(join(staging, 'bin/python'), ['-I', helper, file, version], staging)
}

async function installOfficial(root, { strategy, staging, bundle, release }) {
  const cached = await materializeCachedArtifact(root, strategy, bundle)
  const file = cached ?? await downloadVerified(strategy, bundle)
  if (strategy.type === 'npm') {
    await command('npm', ['install', '--prefix', staging, '--omit=dev', '--save-exact', '--no-audit', '--no-fund', file], staging)
    const installed = JSON.parse(readFileSync(join(staging, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8'))
    if (installed.name !== '@deepseek-ai/dsh' || installed.version !== release.version) throw new Error('安装后的 npm 包身份与模板不符')
  } else {
    await installDshWheel(staging, file, strategy.package.split('==')[1])
  }
}

function available(port) {
  return new Promise(resolvePort => {
    const server = createServer()
    server.once('error', () => resolvePort(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolvePort(true)))
  })
}

function versionsFor(template, version) {
  const release = template.versions.find(item => item.version === version)
  if (!release) throw new Error('请选择模板中已审核的版本')
  return release
}

function compatibleStrategies(root, release, selection) {
  const allowed = release.strategies.filter(item => supportsStrategy(item))
  const selected = selection && selection !== 'auto' ? allowed.filter(item => item.type === selection) : allowed
  if (!selected.length) throw new Error('所选版本在当前设备上没有此安装方式')
  // When both runtimes fit, a preloaded artifact saves an online dependency
  // resolution. Its contents and permissions are validated at materialization.
  const shared = selectedCache(root)
  const cached = item => existsSync(join(root, 'state/artifacts', item.sha256)) ||
    !!(shared && existsSync(join(shared.defaultDataRoot,'_cache',item.sha256)))
  return selected.sort((a, b) => Number(cached(b)) - Number(cached(a)))
}

async function materialize(root, releases, release, selection, installPackage) {
  const dest = join(releases, release.version)
  if (lstatSync(dest, { throwIfNoEntry: false })) {
    privateDirectory(dest)
    const saved = readJson(join(dest, '.relay-release.json'))
    if (saved.version !== release.version || !release.strategies.some(item => item.type === saved.strategy)) throw new Error('已有版本目录未通过验证')
    return saved.strategy
  }
  const errors = []
  for (const strategy of compatibleStrategies(root, release, selection)) {
    const staging = mkdtempSync(join(releases, '.staging-'))
    const bundle = mkdtempSync(join(releases, '.download-'))
    try {
      await installPackage({ release, strategy, staging, bundle })
      const { command: bin, args } = releaseCommand(staging, strategy.type)
      const helpHome = privateDirectory(join(bundle, 'probe-home'))
      await command(bin, [...args, '--profile', 'web', '--help'], staging, { ...process.env, DSH_HOME: helpHome }, 30000)
      writeJson(join(staging, '.relay-release.json'), { version: release.version, strategy: strategy.type })
      renameSync(staging, dest)
      syncDirectory(releases)
      return strategy.type
    } catch (err) {
      if (err.code === 'INVALID_ARTIFACT_CACHE' || err.code === 'VOLUME_UNAVAILABLE') throw err
      errors.push(`${strategy.type}：${redactSecret(err.message)}`)
    }
    finally { remove(staging); remove(bundle) }
  }
  throw new Error(errors.join('\n'))
}

function switchCurrent(dir, version) {
  const target = 'releases/' + version
  privateDirectory(join(dir, target))
  const old = lstatSync(join(dir, 'current'), { throwIfNoEntry: false })
  if (old && !old.isSymbolicLink()) throw new Error('current 不是受管版本软链')
  const temp = join(dir, '.current-' + randomUUID())
  symlinkSync(target, temp)
  try { renameSync(temp, join(dir, 'current')); syncDirectory(dir) } finally { rmSync(temp, { force: true }) }
}

export function createInstaller(store, supervisor, { checkRoute, installPackage = params => installOfficial(store.root, params) } = {}) {
  const templates = listTemplates()
  const portReservations = new Map()
  function dirFor(id) {
    if (!validId(id)) throw new Error('应用 ID 无效')
    return join(store.paths.apps, id)
  }
  function save(id, value) {
    store.update(({ apps }) => {
      const index = apps.findIndex(item => item.id === id)
      if (index >= 0) { if (value) apps[index] = value; else apps.splice(index, 1) }
      else if (value) apps.push(value)
    })
  }
  async function build(template, id, dir, options) {
    const config = store.config()
    const occupied = new Set(store.apps().map(app => app.runtime?.port))
    occupied.add(config.daemon.port)
    function reserved(port) { return occupied.has(port) || [...portReservations.values()].includes(port) }
    async function reserve(port) {
      if (reserved(port) || !await available(port) || reserved(port)) return false
      portReservations.set(id, port)
      return true
    }
    const range = config.portRange
    let port = template.runtime.defaultPort
    if (port >= range.min && port <= range.max && !reserved(port) && !await available(port)) {
      try {
        const probe = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000), redirect: 'manual' })
        await probe.body?.cancel()
        if (!reserved(port) && probe.status === 401 && id === template.id) throw conflict('默认端口已有受保护的服务，可先使用「接入已有应用」探测 DSH')
      } catch (err) { if (err.status === 409) throw err }
    }
    if (port < range.min || port > range.max || !await reserve(port)) {
      for (port = range.min; port <= range.max && !await reserve(port); port++) {}
      if (port > range.max) throw conflict('没有空闲的应用端口')
    }
    const homeDir = privateDirectory(join(dir, 'home'))
    let workspaceDir = options.workspaceDir, workspaceStorage, workspaceGrant
    if (!workspaceDir) {
      const prepared=prepareWorkspace(store,template,id,dataSelection(store,options.dataRoot,options.volumeId))
      workspaceDir=prepared.workspaceDir
      workspaceStorage=prepared.workspaceStorage
    } else if (workspaceDir===join(dir,'workspace')) privateDirectory(workspaceDir)
    else {
      if (!isAbsolute(workspaceDir) || resolve(workspaceDir) === '/' || !lstatSync(workspaceDir).isDirectory()) throw new Error('授权工作目录须为已有绝对目录')
      const candidate = realpathSync(workspaceDir), relayRoot = realpathSync(store.root)
      if (!relative(relayRoot, candidate).startsWith('..' + '/') || !relative(candidate, relayRoot).startsWith('..' + '/')) throw new Error('工作目录须在控制台持久卷目录树之外')
      accessSync(workspaceDir, F.R_OK | F.W_OK | F.X_OK)
      workspaceDir=candidate
      workspaceGrant=grantWorkspace(store,candidate)
    }
    const now = new Date().toISOString()
    return { id, name: template.name, templateId: template.id, managementMode: 'managed', desiredState: 'running', autoStart: true,
      currentVersion: options.version || template.defaultVersion, previousVersions: [], installStrategy: null,
      runtime: { adapter: 'process', bindHost: '127.0.0.1', port, homeDir, workspaceDir, ...(workspaceStorage && {workspaceStorage}), ...(workspaceGrant && {workspaceGrant}),
        launchTokenFile: join(dir, 'run/dsh-launch.token'), activeTrustedHosts: [] },
      routing: { slug: id, mountPath: '/openclaw/apps/' + id, legacyAlias: null,
        authMode: template.routing.authMode, stripPrefix: template.routing.stripPrefix, cookiePrefix: template.routing.cookiePrefix,
        websocketPaths: template.routing.websocketPaths, enabledChannels: { lan: true, mobile: false, ...options.enabledChannels } },
      verification: { modelStatus: 'unverified', mobileVerifiedAt: null, mobileVerifiedConfigHash: null, lastRouteCheck: null },
      createdAt: now, updatedAt: now }
  }

  function cleanUninstall(dir, purge, keepOldWorkspace=false) {
    for (const file of ['current', 'releases', 'run', 'logs', ...(purge ? ['home', ...(keepOldWorkspace ? [] : ['workspace'])] : [])]) removePrivateAppChild(dir,file)
  }
  function canResumeUninstall(id, instanceCreatedAt) {
    if (typeof instanceCreatedAt !== 'string' || !instanceCreatedAt || store.apps().some(app => app.id === id)) return false
    const file = join(dirFor(id), '.relay-operation.json')
    if (!existsSync(file)) return false
    const marker = readJson(file)
    return marker.operation === 'uninstall' && marker.instanceCreatedAt === instanceCreatedAt
  }
  function recover() {
    enrollExistingGrants(store)
    const apps = store.apps()
    for (const item of readdirSync(store.paths.apps, { withFileTypes: true })) {
      if (!item.isDirectory() || !validId(item.name)) continue
      recoverWorkspaceCopies(store,item.name)
      const dir = dirFor(item.name), marker = join(dir, '.relay-operation.json')
      const app = apps.find(a => a.id === item.name)
      if (!existsSync(marker)) continue
      const pending = readJson(marker)
      if (pending.operation === 'uninstall' && !app) {
        try {
          if (pending.purge) purgeWorkspace(store,item.name,pending.workspaceStorage)
          cleanUninstall(dir, pending.purge === true,!!pending.workspaceStorage)
        }
        catch { continue } // Keep the original receipt for retry after permissions/disk are repaired.
      }
      else if (pending.operation !== 'uninstall') {
        // Publication precedes the gateway probe. If the daemon died in that
        // interval, restore the registered previous release and its routing.
        const old = pending.old
        if (old) {
          if (old.id !== item.name || old.managementMode !== 'managed') throw new Error('中断事务记录无效')
          versionsFor(templates.find(t => t.id === old.templateId), old.currentVersion)
          switchCurrent(dir, old.currentVersion)
        } else rmSync(join(dir, 'current'), { force: true })
        if (app || old) save(item.name, old ?? null)
        const releases = join(dir, 'releases')
        if (existsSync(releases)) {
          for (const part of readdirSync(releases)) {
            if (/^\.(?:staging|download)-[a-zA-Z0-9]+$/.test(part)) remove(join(releases, part))
          }
        }
      }
      rmSync(marker)
    }
  }

  async function execute(operation, id, options = {}, stage = () => {}) {
    if (!['install', 'upgrade', 'rollback', 'uninstall'].includes(operation)) throw new Error('未知生命周期操作')
    const old = store.apps().find(a => a.id === id)
    if (operation === 'install' && old) throw conflict('此应用已经登记')
    const resume = operation === 'uninstall' && canResumeUninstall(id, options.instanceCreatedAt)
    if (operation !== 'install' && old?.managementMode !== 'managed' && !resume) throw conflict('此操作需要控制台托管应用')
    if (old && options.instanceCreatedAt && options.instanceCreatedAt !== old.createdAt) throw conflict('应用实例已经发生变化')
    await stage('preflight', '检查设备、版本与应用目录')
    const dir = privateDirectory(dirFor(id)), marker = join(dir, '.relay-operation.json')
    if (operation==='install' && existsSync(marker) && readJson(marker).operation==='uninstall')
      throw conflict('之前的卸载清理尚未完成，请挂回原数据盘并重试原卸载任务，再安装同名应用')
    if (operation === 'uninstall') {
      const purge = resume ? readJson(marker).purge === true : options.purgeData === true
      if (purge && !resume && options.confirmAppName !== old.name) throw new Error('请再次输入完整应用名确认清理数据')
      await stage('download', '检查卸载范围')
      const workspaceStorage = resume ? readJson(marker).workspaceStorage : old.runtime?.workspaceStorage
      if (!resume) writeJson(marker, { operation, purge, instanceCreatedAt: old.createdAt, workspaceStorage })
      await stage('start', '停止托管进程')
      await supervisor.stop(id)
      await stage('route', '撤销应用入口')
      if (old) save(id, null)
      if (purge) purgeWorkspace(store,id,workspaceStorage)
      cleanUninstall(dir, purge,!!workspaceStorage)
      rmSync(marker)
      return { removed: true }
    }

    const template = templates.find(t => t.id === (old?.templateId ?? options.templateId ?? 'dsh'))
    if (!template?.compatible) throw new Error(template?.compatibilityReason || '设备架构或模板不受支持')
    const next = old ? structuredClone(old) : await build(template, id, dir, options)
    const version = options.version || (operation === 'rollback' ? old.previousVersions[0] : next.currentVersion)
    const release = versionsFor(template, version)
    if (old && version === old.currentVersion) throw conflict('该版本已激活')
    if (operation === 'rollback' && !old.previousVersions.includes(version)) throw new Error('只能回退到已保留版本')
    const releases = privateDirectory(join(dir, 'releases'))
    const disk = statfsSync(releases)
    const requiredBytes = 500 * 1024 ** 2
    if (!existsSync(join(releases, version)) && disk.bavail * disk.bsize < requiredBytes) throw new Error('安装需要至少 ' + formatBytes(requiredBytes) + ' 可用空间')
    await stage('download', operation === 'rollback' ? '检查保留的版本' : '下载、校验 SHA-256 与运行时')
    if (operation === 'rollback' && !existsSync(join(releases, version))) throw new Error('保留版本目录缺失')
    writeJson(marker, { operation, old: old ?? null, version })
    try { next.installStrategy = await materialize(store.root, releases, release, options.strategy, installPackage) }
    catch (err) { rmSync(marker); throw err }
    next.currentVersion = version
    next.previousVersions = old ? [...new Set([old.currentVersion, ...old.previousVersions])].filter(v => v !== version).slice(0, 2) : []
    next.updatedAt = new Date().toISOString()
    next.verification.mobileVerifiedAt = null
    next.verification.mobileVerifiedConfigHash = null
    next.desiredState = 'running'
    next.runtime.activeTrustedHosts = desiredTrustedHosts(next, store.config())
    let registered = false
    try {
      await stage('start', '切换版本、启动服务并等待鉴权探针')
      if (old) await supervisor.stop(id)
      switchCurrent(dir, version)
      await supervisor.start(next)
      await stage('route', '发布路由并检查入口')
      save(id, next)
      registered = true
      if (checkRoute) await checkRoute(next)
    } catch (err) {
      await supervisor.stop(id)
      if (registered) save(id, old ?? null)
      if (old) {
        switchCurrent(dir, old.currentVersion)
        if (old.desiredState === 'running') await supervisor.start(old)
      } else rmSync(join(dir, 'current'), { force: true })
      if (!old?.previousVersions.includes(version)) remove(join(releases, version))
      rmSync(marker, { force: true })
      const recovery = old ? `，已恢复至 v${old.currentVersion}` : ''
      throw new Error(redactSecret(err.message) + recovery)
    }
    rmSync(marker)
    for (const previous of old?.previousVersions ?? []) {
      if (previous !== version && !next.previousVersions.includes(previous)) {
        versionsFor(template, previous)
        remove(join(releases, previous))
      }
    }
    return next
  }
  return {
    async execute(operation, id, options, stage) {
      try { return await execute(operation, id, options, stage) }
      finally { portReservations.delete(id) }
    }, recover, canResumeUninstall,
  }
}
