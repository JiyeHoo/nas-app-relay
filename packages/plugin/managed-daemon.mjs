import { fork } from 'node:child_process'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { readJson } from '../core/atomic-fs.mjs'

const inherited = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR', 'TMP', 'TEMP',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
  'NAS_RELAY_DATA_MOUNTS',
]

function listening(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(1500, () => socket.destroy(new Error('daemon port check timed out')))
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', error => { if (error.code === 'ECONNREFUSED') resolve(false); else reject(error) })
  })
}

export function managedDaemon(root, {
  daemonFile = join(root, 'current/packages/daemon/main.mjs'),
  backoffMs = [1000, 2000, 5000, 10000, 30000], readyTimeoutMs = 90000, stopTimeoutMs = 8000,
} = {}) {
  let phase = 'idle', generation = 0, failures = 0
  let owned, retryTimer, log

  function terminate(record) {
    if (!record.terminating) {
      record.terminating = true
      clearTimeout(record.readyTimer)
      record.child.kill('SIGTERM')
      record.killTimer = setTimeout(() => record.child.kill('SIGKILL'), stopTimeoutMs)
    }
    return record.closed
  }

  function retry(epoch) {
    if (epoch !== generation) return
    if (failures >= backoffMs.length) {
      phase = 'failed'
      log?.warn?.('NAS 控制台启动连续失败，请检查持久卷、监听端口并重新加载插件')
      return
    }
    phase = 'starting'
    const wait = backoffMs[failures++]
    retryTimer = setTimeout(() => { void launch(epoch) }, wait)
  }

  async function launch(epoch) {
    if (epoch !== generation) return
    phase = 'starting'
    try {
      const { daemon } = readJson(join(root, 'state/config.json'))
      if (daemon?.bindHost !== '127.0.0.1' || !Number.isInteger(daemon.port) || daemon.port < 1024 || daemon.port > 65535) {
        throw new Error('Invalid daemon endpoint')
      }
      const inUse = await listening(daemon.port)
      if (epoch !== generation) return
      if (inUse) {
        phase = 'external'
        log?.info?.('控制台端口已有监听，沿用独立托管')
        return
      }
      const env = { NAS_RELAY_ROOT: root, NAS_RELAY_GATEWAY_MANAGED: '1' }
      for (const name of inherited) if (process.env[name] !== undefined) env[name] = process.env[name]
      const child = fork(daemonFile, [], { cwd: root, env, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
      const record = { child }
      owned = record
      record.closed = new Promise(resolve => child.once('close', () => {
        clearTimeout(record.readyTimer)
        clearTimeout(record.killTimer)
        if (owned === record) owned = null
        resolve()
        if (epoch !== generation || phase === 'external') return
        if (record.selfUpdate) {
          failures = 0
          retryTimer = setTimeout(() => { void launch(epoch) }, 100)
          return
        }
        if (record.readyAt && Date.now() - record.readyAt >= 60000) failures = 0
        retry(epoch)
      }))
      child.on('error', () => log?.warn?.('控制台子进程启动或通信失败'))
      child.on('message', message => {
        if (epoch !== generation || owned !== record || record.terminating) return
        if (message?.type === 'relay-self-update-restart') record.selfUpdate = true
        else if (message?.type === 'relay-ready') {
          clearTimeout(record.readyTimer)
          record.readyAt = Date.now()
          phase = 'ready'
          log?.info?.('NAS 控制台已就绪')
        } else if (message?.type === 'relay-port-in-use') {
          clearTimeout(record.readyTimer)
          phase = 'external'
          log?.info?.('控制台端口已由其他进程取得，沿用独立托管')
        }
      })
      record.readyTimer = setTimeout(() => {
        log?.warn?.('控制台未在规定时间内就绪，将重新启动')
        void terminate(record)
      }, readyTimeoutMs)
    } catch {
      log?.warn?.('无法检查或启动 NAS 控制台')
      retry(epoch)
    }
  }

  return {
    status: () => phase,
    async start(ctx = {}) {
      if (phase !== 'idle' && phase !== 'stopped') return
      failures = 0
      log = ctx.logger
      await launch(++generation)
    },
    async stop() {
      generation++
      clearTimeout(retryTimer)
      phase = 'stopped'
      if (owned) await terminate(owned)
    },
  }
}
