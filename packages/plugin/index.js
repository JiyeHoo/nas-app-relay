import { fileURLToPath } from 'node:url'
import { join, isAbsolute } from 'node:path'
import { readPrivate } from '../core/atomic-fs.mjs'
import { originAllowed, safeRequestPath, signSession, verifySession } from '../core/security.mjs'
import { hotRoutes } from './hot-routes.mjs'
import { managedDaemon } from './managed-daemon.mjs'
import { showLogin, noStore } from './login-page.mjs'
import { createProxy, rejectUpgrade } from './proxy.mjs'
import { upgradeDiagnostics } from './upgrade-diagnostics.mjs'

const consoleMount = '/openclaw/console'
const authMount = '/openclaw/relay-auth'
const appsMount = '/openclaw/apps'
const legacyMount = '/openclaw/dsh'
const legacyConnect = '/openclaw/dsh-connect'
const consoleCookie = 'nas-relay-console-sess'

function respond(res, status, headers = {}) {
  res.writeHead(status, { ...noStore, ...headers }).end()
}

function cookieValue(req, name) {
  const prefix = name + '='
  const matches = String(req.headers.cookie ?? '').split(';').map(s => s.trim()).filter(s => s.startsWith(prefix))
  return matches.length === 1 ? matches[0].slice(prefix.length) : ''
}

function sessionCookie(name, value, mount, secure, maxAge = 43200) {
  return `${name}=${value}; Path=${mount}/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`
}

function appSessionScope(app) {
  return 'app:' + app.appId + (app.sessionNamespace ? ':' + app.sessionNamespace : '')
}

function requestInfo(req, snapshot) {
  if (!snapshot) return { error: 503 }
  if (!safeRequestPath(req.url)) return { error: 404 }
  const deployment = snapshot.hosts.get(req.headers.host)
  if (!deployment) return { error: 404 }
  if (!originAllowed(req, deployment)) return { error: 403 }
  const queryAt = req.url.indexOf('?')
  return {
    deployment, snapshot,
    pathname: queryAt < 0 ? req.url : req.url.slice(0, queryAt),
    query: queryAt < 0 ? '' : req.url.slice(queryAt),
  }
}

function applicationTarget(info, allowLegacy) {
  const { pathname, query, snapshot, deployment } = info
  let mount, app
  if (pathname.startsWith(appsMount + '/')) {
    app = snapshot.bySlug.get(pathname.slice(appsMount.length + 1).split('/', 1)[0])
    mount = app?.mountPath
  } else if (allowLegacy && (pathname === legacyMount || pathname.startsWith(legacyMount + '/'))) {
    app = snapshot.legacy
    mount = legacyMount
  }
  if (!app?.enabledChannels[deployment.channel]) return
  const relative = pathname.slice(mount.length)
  if (app.authMode === 'dsh-token-exchange' && /^\/connect(?:\/|$)/.test(decodeURIComponent(relative))) return
  return { app, deployment, relative, mount, path: (app.stripPrefix === false ? pathname : relative || '/') + query,
    upstream: { host: app.upstreamHost, port: app.upstreamPort } }
}

export default {
  id: 'nas-app-relay',
  register(api) {
    let pluginHash
    try {
      const meta = JSON.parse(readPrivate(fileURLToPath(new URL('../../release-meta.json',import.meta.url)),4096))
      if (/^[a-f0-9]{64}$/.test(meta.pluginHash ?? '')) pluginHash=meta.pluginHash
    } catch { /* Source checkouts and legacy releases have no metadata. */ }
    const { relayRoot, legacyDshMount = false, manageDaemon = false } = api.pluginConfig ?? {}
    if (typeof relayRoot !== 'string' || !isAbsolute(relayRoot)) throw new Error('relayRoot must be an absolute path')
    const getSnapshot = hotRoutes(relayRoot)
    const warnUpgrade = upgradeDiagnostics(api.logger?.warn?.bind(api.logger) ?? console.warn)
    const secret = name => {
      const value = readPrivate(join(relayRoot, 'state', 'secrets', name + '.key'), 128).trim()
      if (!/^[0-9a-f]{64}$/i.test(value)) throw new Error('Invalid relay key')
      return value
    }
    const proxy = createProxy(target => {
      const snapshot = getSnapshot()
      const active = snapshot?.byId.get(target.app.appId)
      const channel = target.deployment.channel
      return active?.enabledChannels[channel] && snapshot.channels[channel].origin === target.deployment.origin &&
        active.upstreamHost === target.upstream.host && active.upstreamPort === target.upstream.port &&
        active.authMode === target.app.authMode && active.sessionNamespace === target.app.sessionNamespace &&
        active.stripPrefix === target.app.stripPrefix &&
        (active.mountPath === target.mount || active.legacyAlias === target.mount) &&
        (!target.websocket || active.websocketPaths.includes(target.relative))
    }, () => secret('internal-bridge'))
    const daemon = manageDaemon === true && (api.registrationMode ?? 'full') === 'full'
      ? managedDaemon(relayRoot) : null
    api.registerService({
      id: 'nas-app-relay',
      start(ctx) { return daemon?.start(ctx) },
      async stop() { proxy.close(); await daemon?.stop() },
    })

    // A gateway-auth route runs only after OpenClaw has authorized the request.
    // Never inspect, forward or persist the Authorization header here.
    async function login(req, res, info) {
      const { snapshot, pathname, deployment, query } = info
      if (req.method !== 'POST') return respond(res, 405, { Allow: 'POST' })
      if (query || req.headers['transfer-encoding'] || (req.headers['content-length'] ?? '0') !== '0') return respond(res, 400)
      const { secure } = deployment
      let cookie
      if (pathname === authMount + '/console-login') {
        cookie = sessionCookie(consoleCookie, signSession(secret('console-session'), 'console'), consoleMount, secure)
      } else {
        const legacy = legacyDshMount && pathname === legacyConnect
        const prefix = authMount + '/connect/'
        const app = legacy ? snapshot.legacy : pathname.startsWith(prefix) && snapshot.byId.get(pathname.slice(prefix.length))
        if (!app || !app.enabledChannels[deployment.channel]) return respond(res, 404)
        const mount = legacy ? legacyMount : app.mountPath
        if (app.authMode === 'dsh-token-exchange') cookie = await proxy.exchange(app, mount, deployment)
        else if (app.authMode === 'relay-gateway-session') {
          cookie = sessionCookie('nas-relay-sess-' + app.appId,
            signSession(secret('relay-session'), appSessionScope(app)), mount, secure)
        } else return respond(res, 404)
      }
      respond(res, 204, { 'Set-Cookie': cookie })
    }

    async function consoleRoute(req, res, info) {
      const { deployment, pathname, query, snapshot } = info
      if (pathname === consoleMount) return respond(res, 307, { Location: consoleMount + '/' + query })
      if (!pathname.startsWith(consoleMount + '/')) return respond(res, 404)
      const relative = pathname.slice(consoleMount.length)
      if (relative.startsWith('/_nas-relay-internal/')) return respond(res, 404)
      const read = req.method === 'GET' || req.method === 'HEAD'
      if (relative === '/login' && read) {
        return showLogin(req, res, { title: '登录迅雷 NAS 应用中心', mount: consoleMount,
          endpoint: authMount + '/console-login', revision: snapshot.revision })
      }
      if (!verifySession(secret('console-session'), 'console', cookieValue(req, consoleCookie))) {
        if (read && !relative.startsWith('/api/') && req.headers.accept?.includes('text/html')) {
          return respond(res, 303, { Location: consoleMount + '/login' })
        }
        return respond(res, 401)
      }
      if (relative === '/api/v1/auth/logout' && req.method === 'POST') {
        return respond(res, 204, { 'Set-Cookie': sessionCookie(consoleCookie, '', consoleMount, deployment.secure, 0) })
      }
      return proxy.forward(req, res, {
        deployment, mount: consoleMount, relative, path: relative + query, upstream: snapshot.daemonTarget, pluginHash,
      })
    }

    function appAuthorized(req, app) {
      if (app.authMode !== 'relay-gateway-session') return true
      return verifySession(secret('relay-session'), appSessionScope(app), cookieValue(req, 'nas-relay-sess-' + app.appId))
    }

    async function appRoute(req, res, info) {
      const target = applicationTarget(info, legacyDshMount)
      if (!target) return respond(res, 404)
      const { app, mount, relative } = target
      if (!relative) return respond(res, 307, { Location: mount + '/' + info.query })
      const loginPath = app.authMode === 'dsh-token-exchange' ? '/login' : '/_relay-login'
      const read = req.method === 'GET' || req.method === 'HEAD'
      if (app.authMode !== 'app-native-only' && relative === loginPath && read) {
        return showLogin(req, res, {
          title: app.authMode === 'dsh-token-exchange' ? '登录 DeepSeek Harness' : '登录迅雷 NAS 应用',
          mount, endpoint: mount === legacyMount ? legacyConnect : authMount + '/connect/' + app.appId,
          revision: info.snapshot.revision,
        })
      }
      if (!appAuthorized(req, app)) {
        if (read && req.headers.accept?.includes('text/html')) return respond(res, 303, { Location: mount + loginPath })
        return respond(res, 401)
      }
      return proxy.forward(req, res, target)
    }

    function handle(handler) {
      return async (req, res) => {
        try {
          const info = requestInfo(req, getSnapshot())
          if (info.error) respond(res, info.error)
          else await handler(req, res, info)
        } catch {
          if (!res.headersSent) respond(res, 503)
          else res.destroy()
        }
        return true
      }
    }
    function handleUpgrade(req, socket, head) {
      let stage = 'validate-request'
      try {
        const info = requestInfo(req, getSnapshot())
        if (info.error) return rejectUpgrade(socket, info.error)
        stage = 'resolve-route'
        const target = applicationTarget(info, legacyDshMount)
        if (req.method !== 'GET' || !target || !target.app.websocketPaths.includes(target.relative)) return rejectUpgrade(socket, 404)
        stage = 'check-origin'
        if (req.headers.origin !== info.deployment.origin) return rejectUpgrade(socket, 403)
        stage = 'verify-session'
        if (!appAuthorized(req, target.app)) return rejectUpgrade(socket, 401)
        stage = 'open-upstream'
        return proxy.upgrade(req, socket, head, { ...target, websocket: true })
      } catch (error) {
        warnUpgrade(stage, error)
        return rejectUpgrade(socket, 503)
      }
    }
    api.registerHttpRoute({ path: authMount, match: 'prefix', auth: 'gateway', handler: handle(login) })
    api.registerHttpRoute({ path: consoleMount, match: 'prefix', auth: 'plugin', handler: handle(consoleRoute) })
    api.registerHttpRoute({ path: appsMount, match: 'prefix', auth: 'plugin', handler: handle(appRoute), handleUpgrade })
    if (legacyDshMount) {
      api.registerHttpRoute({ path: legacyMount, match: 'prefix', auth: 'plugin', handler: handle(appRoute), handleUpgrade })
      api.registerHttpRoute({ path: legacyConnect, match: 'exact', auth: 'gateway', handler: handle(login) })
    }
  },
}
