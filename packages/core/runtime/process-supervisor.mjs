import { fork } from 'node:child_process'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { constants as F, openSync, closeSync, fstatSync, lstatSync, renameSync, writeSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { processIdentity, readPrivate, writePrivate } from '../atomic-fs.mjs'
import { validId, privateDirectory } from '../paths.mjs'
import { redactSecret } from '../redact.mjs'
import { validateTarget } from '../route-publisher.mjs'
import { pinRuntimeWorkspace } from '../granted-workspace.mjs'

export function desiredTrustedHosts(app, config) {
  const hosts = new Set()
  for (const name of ['lan', 'mobile']) {
    if (!app.routing.enabledChannels[name]) continue
    const { origin, portlessHost } = config.channels[name]
    hosts.add(new URL(origin).host)
    if (portlessHost) hosts.add(portlessHost)
  }
  return [...hosts].sort()
}

export function releaseCommand(releaseDir, strategy) {
  if (strategy === 'python-wheel') {
    // Venv console scripts include the absolute staging path in their shebang.
    // The relocated venv's own Python executes the wrapper after atomic rename.
    return { command: join(releaseDir, 'bin/python'), args: ['-I', join(releaseDir, 'bin/dsh')] }
  }
  if (strategy !== 'npm') throw new Error('未知安装策略')
  return { command: join(releaseDir, 'node_modules/.bin/dsh'), args: [] }
}

function appendLog(path, line, maxLogBytes) {
  const fd = openSync(path, F.O_WRONLY | F.O_APPEND | F.O_CREAT | F.O_NOFOLLOW | F.O_NONBLOCK, 0o600)
  let rotate = false
  try {
    const st = fstatSync(fd)
    if (st.uid !== process.getuid() || !st.isFile() || st.nlink !== 1 || (st.mode & 0o7777) !== 0o600) throw new Error('运行日志权限无效')
    writeSync(fd, redactSecret(line).slice(0, 16384) + '\n')
    rotate = st.size >= maxLogBytes
  } finally { closeSync(fd) }
  if (rotate) {
    if (lstatSync(path + '.1', { throwIfNoEntry: false })) renameSync(path + '.1', path + '.2')
    renameSync(path, path + '.1')
  }
}

export function createSupervisor(store, { readyTimeout = 20000, retryDelays = [1000, 2000, 5000, 10000, 30000],
  maxLogBytes = 5 * 1024 * 1024 } = {}) {
  const records = new Map()
  const restorations = new Map()
  let closing = false
  function directory(id) {
    if (!validId(id)) throw new Error('无效应用 ID')
    return join(store.paths.apps, id)
  }
  function status(id) {
    const r = records.get(id)
    return { state: r?.state ?? 'stopped', pid: r?.child?.pid ?? null, startedAt: r?.startedAt ?? null,
      restartCount: r?.restartCount ?? 0, activeTrustedHosts: r?.state === 'running' ? r.hosts : [], lastError: r?.lastError ?? null }
  }
  function ownedProcess(id) {
    const record = records.get(id)
    const child = record?.child
    if (record?.state === 'running' && record.identity && child?.exitCode === null && child.signalCode === null)
      return {pid:child.pid,identity:record.identity}
    return null
  }
  function logs(id, lines = 50) {
    const dir = join(directory(id), 'logs')
    const count = Math.min(1000, Math.max(1, Number(lines) || 50))
    const result = []
    for (const name of ['runtime.log', 'runtime.log.1', 'runtime.log.2']) {
      try { result.unshift(...readPrivate(join(dir, name), maxLogBytes + 32768).trimEnd().split('\n').slice(-count)) }
      catch (err) { if (err.code !== 'ENOENT') throw err }
      if (result.length >= count) break
    }
    return result.slice(-count).map(redactSecret)
  }
  async function terminate(r) {
    if (!r.child) return
    const pid = r.child.pid
    function signal(kind) {
      if (!pid || !r.child) return
      try { process.kill(-pid, kind) } catch (err) { if (err.code !== 'ESRCH') throw err }
    }
    signal('SIGTERM')
    const timer = setTimeout(() => signal('SIGKILL'), 5000)
    try { await r.closed } finally { clearTimeout(timer) }
  }
  function cancelRestoration(id) {
    const restore = restorations.get(id)
    if (restore) { clearTimeout(restore.timer); restorations.delete(id) }
  }
  async function stop(id) {
    cancelRestoration(id)
    const r = records.get(id)
    if (!r) return status(id)
    r.intentional = true
    clearTimeout(r.timer)
    r.state = 'stopping'
    await terminate(r)
    r.state = 'stopped'
    return status(id)
  }
  function begin(app, previous, restoredAttempts = 0) {
    if (closing || app.managementMode !== 'managed') throw new Error('当前状态不允许托管此应用')
    validateTarget(app.runtime.bindHost, app.runtime.port)
    const dir = directory(app.id)
    privateDirectory(dir)
    const run = privateDirectory(join(dir, 'run'))
    const logPath = join(privateDirectory(join(dir, 'logs')), 'runtime.log')
    const tokenFile = join(run, 'dsh-launch.token')
    if (app.runtime.launchTokenFile !== tokenFile) throw new Error('托管启动令牌路径无效')
    rmSync(tokenFile, { force: true })
    const hosts = desiredTrustedHosts(app, store.config())
    const listener = 'http://127.0.0.1:' + app.runtime.port + '/'
    const launch = releaseCommand(join(dir, 'current'), app.installStrategy)
    launch.args.push('--profile', 'web', '--no-open', '--host', '127.0.0.1', '--port', String(app.runtime.port),
      '--public-url', listener, ...hosts.flatMap(host => ['--trusted-host', host]))
    const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      !name.startsWith('OPENCLAW_') && !name.startsWith('NAS_RELAY_')))
    const pinned = pinRuntimeWorkspace(store,app)
    let child
    try {
      const cwd = pinned && process.platform==='linux' ? '/proc/'+process.pid+'/fd/'+pinned.fd : app.runtime.workspaceDir
      child = fork(new URL('./dsh-launcher.mjs', import.meta.url), [], {
        execArgv: [], detached: true, cwd,
        env: { ...environment, DSH_HOME: app.runtime.homeDir }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      })
    } finally { pinned?.close() }
    const r = { state: 'starting', startedAt: new Date().toISOString(), hosts, child, intentional: false,
      failures: previous?.failures ?? [], restartCount: previous ? previous.restartCount + 1 : restoredAttempts }
    if (process.platform === 'linux' && child.pid) {
      try { r.identity = processIdentity(child.pid) } catch { /* Optional telemetry needs a verified birth time. */ }
    }
    records.set(app.id, r)
    let ready = false, tokenWritten = false, launchFailure
    r.closed = new Promise(resolve => child.once('close', (code, signal) => {
      r.child = null
      if (records.get(app.id) !== r) { resolve(); return }
      rmSync(join(run, 'app.pid'), { force: true })
      rmSync(tokenFile, { force: true })
      r.state = r.intentional ? 'stopped' : 'crashed'
      if (!r.intentional) r.lastError = launchFailure ?? `进程退出 (${signal ?? code})`
      resolve()
      if (closing || r.intentional || (!ready && !previous)) return
      r.failures = r.failures.filter(t => Date.now() - t < 60000)
      r.failures.push(Date.now())
      if (r.failures.length >= 5) return
      const ms = retryDelays[Math.min(r.failures.length - 1, retryDelays.length - 1)]
      r.timer = setTimeout(() => {
        if (closing || r.intentional || records.get(app.id) !== r) return
        const saved = store.apps().find(item => item.id === app.id && item.managementMode === 'managed' &&
          item.desiredState === 'running' && item.createdAt === app.createdAt && item.currentVersion === app.currentVersion)
        if (!saved) return
        try { begin(saved, r).catch(() => {}) } catch (err) { r.lastError = redactSecret(err.message) }
      }, ms)
    }))
    child.once('exit', () => {
      // A killed launcher may leave its child holding the stdout pipes open.
      // Reap the group we just spawned before waiting for the streams to close.
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL') } catch (err) { if (err.code !== 'ESRCH') launchFailure = '子进程组回收失败' }
      }
    })
    child.once('error', err => { launchFailure = '无法启动进程：' + (err.code ?? 'spawn') })
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream, crlfDelay: Infinity }).on('line', line => {
        try {
          const clean = line.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
          const announced = /^\s*dsh web:\s+(\S+)/.exec(clean)?.[1]
          if (announced) {
            const url = new URL(announced), token = url.searchParams.get('token')
            if (url.origin + url.pathname !== listener || !/^[A-Za-z0-9_-]{43}$/.test(token ?? '')) throw new Error('DSH 登录凭据格式或来源无效')
            writePrivate(tokenFile, token + '\n')
            tokenWritten = true
          }
          appendLog(logPath, announced ? 'DSH Web 已监听本地端口' : clean, maxLogBytes)
        } catch {
          launchFailure = '运行日志或启动凭据无法安全写入'
          void terminate(r)
        }
      })
    }
    if (child.pid) writePrivate(join(run, 'app.pid'), child.pid + '\n')
    if (child.connected) child.send(launch, err => { if (err) launchFailure = '启动进程通信失败' })
    r.pending = (async () => {
      const deadline = Date.now() + readyTimeout
      while (Date.now() < deadline && r.child && !r.intentional && !launchFailure) {
        if (tokenWritten) {
          try {
            const response = await fetch(listener, { signal: AbortSignal.timeout(750), redirect: 'manual' })
            await response.body?.cancel()
            if (response.status === 401 && r.child && !r.intentional) {
              r.state = 'running'
              ready = true
              return status(app.id)
            }
          } catch { /* The listener may appear after its launch message. */ }
        }
        await delay(70)
      }
      const message = launchFailure || r.lastError || 'DSH 未在规定时间内通过启动令牌和 HTTP 401 检查'
      if (!r.intentional) { launchFailure = message; r.lastError = message }
      await terminate(r)
      throw new Error(message)
    })()
    return r.pending
  }
  function startProcess(app, restoredAttempts = 0) {
    const existing = records.get(app.id)
    if (existing?.state === 'starting') return existing.pending
    if (existing?.state === 'running') return Promise.resolve(status(app.id))
    if (existing?.child) throw new Error('应用正在停止，请重试')
    if (existing) { existing.intentional = true; clearTimeout(existing.timer) }
    if (lstatSync(join(directory(app.id), 'run/app.pid'), { throwIfNoEntry: false })) {
      // A freshly restarted daemon can beat the old IPC guard's shutdown.
      // Wait for its listener; a PID read from disk is never a signal target.
      const waiting = { state: 'starting', intentional: false, restartCount: restoredAttempts }
      records.set(app.id, waiting)
      waiting.pending = (async () => {
        const deadline = Date.now() + 5500
        while (Date.now() < deadline && !waiting.intentional && !closing) {
          const inUse = await new Promise(resolve => {
            const socket = createConnection({ host: '127.0.0.1', port: app.runtime.port })
            socket.once('error', () => resolve(false))
            socket.once('connect', () => { socket.destroy(); resolve(true) })
          })
          if (!inUse && !waiting.intentional && !closing) return begin(app, undefined, restoredAttempts)
          await delay(100)
        }
        waiting.state = waiting.intentional ? 'stopped' : 'crashed'
        throw new Error('此前记录的运行端口仍被占用或恢复已取消')
      })()
      return waiting.pending
    }
    return begin(app, undefined, restoredAttempts)
  }
  function start(app) {
    // An explicit start or a release switch supersedes any boot recovery.
    cancelRestoration(app.id)
    return startProcess(app)
  }
  function restore(app) {
    const id = app.id
    if (restorations.has(id)) return restorations.get(id).first
    const recovery = { retry: 0 }
    restorations.set(id, recovery)
    async function attempt() {
      if (closing || restorations.get(id) !== recovery) return
      try {
        const saved = store.apps().find(item => item.id === id)
        if (!saved || saved.managementMode !== 'managed' || !saved.autoStart || saved.desiredState !== 'running' ||
            saved.createdAt !== app.createdAt || saved.currentVersion !== app.currentVersion) {
          cancelRestoration(id)
          return
        }
        await startProcess(saved, recovery.retry)
        if (restorations.get(id) === recovery) cancelRestoration(id)
      } catch (err) {
        if (closing || restorations.get(id) !== recovery) return
        const record = records.get(id) ?? {}
        Object.assign(record, {state:'crashed', restartCount:recovery.retry, lastError:redactSecret(err.message)})
        records.set(id, record)
        // This budget covers a complete cold-start sequence, even when each
        // failed readiness check takes long enough to age out of the crash window.
        if (recovery.retry >= retryDelays.length) { cancelRestoration(id); return }
        recovery.timer = setTimeout(() => { void attempt() }, retryDelays[recovery.retry++])
      }
    }
    recovery.first = attempt()
    return recovery.first
  }
  async function close() {
    closing = true
    for (const id of restorations.keys()) cancelRestoration(id)
    await Promise.all([...records.keys()].map(stop))
  }
  return { status, ownedProcess, start, restore, stop, logs, close }
}
