import { Agent, request } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { readPrivate } from '../core/atomic-fs.mjs'
import { safeRequestPath } from '../core/security.mjs'
import { BridgeAgent } from './bridge-agent.mjs'
import { noStore } from './login-page.mjs'

const hopByHop = ['connection', 'upgrade', 'proxy-connection', 'keep-alive', 'proxy-authenticate',
  'proxy-authorization', 'transfer-encoding', 'te', 'trailer']
const dshCookie = /^dsh-auth-[\w-]+=[^;\s]+$/
const appCookiePrefix = app => 'relay-app-' + Buffer.from(app.appId +
  (app.sessionNamespace ? ':' + app.sessionNamespace : '')).toString('base64url') + '.'
const wsHeaders = ['host', 'origin', 'cookie', 'sec-websocket-key', 'sec-websocket-version',
  'sec-websocket-protocol', 'sec-websocket-extensions']

function omitted(headers) {
  return new Set([...hopByHop, ...String(headers.connection ?? '').toLowerCase().split(',').map(s => s.trim())])
}

function upstreamCookies(raw, app) {
  if (!raw || !app) return ''
  const pairs = raw.split(';').map(s => s.trim())
  if (app.authMode === 'dsh-token-exchange') return pairs.filter(pair => dshCookie.test(pair)).join('; ')
  // Only cookies issued by this upstream are returned. Browser-wide Gateway
  // cookies and console/app relay sessions must never reach the application.
  const prefix = appCookiePrefix(app)
  return pairs.filter(pair => pair.startsWith(prefix)).map(pair => pair.slice(prefix.length)).join('; ')
}

function upstreamHeaders(headers, authority, app) {
  const drop = omitted(headers)
  const result = Object.create(null)
  for (const [key, value] of Object.entries(headers)) {
    if (drop.has(key) || ['authorization', 'cookie', 'host', 'forwarded', 'x-real-ip'].includes(key) ||
        /^(?:x-forwarded-|x-openclaw-|x-relay-|proxy-)/.test(key)) continue
    result[key] = value
  }
  result.host = authority
  const cookie = upstreamCookies(headers.cookie, app)
  if (cookie) result.cookie = cookie
  return result
}

function scopedCookies(cookies = [], app, mount, secure) {
  if (!app) return []
  const result = []
  for (const cookie of cookies) {
    const [rawValue, ...rawAttrs] = cookie.split(';').map(s => s.trim())
    const attrs = new Map()
    let valid = true
    for (const attr of rawAttrs) {
      const key = attr.split('=', 1)[0].toLowerCase()
      if (attrs.has(key) || key === 'domain') valid = false
      attrs.set(key, attr)
    }
    if (!valid) continue
    let value = rawValue
    if (app.authMode === 'dsh-token-exchange') {
      if (!dshCookie.test(value) || attrs.get('httponly')?.toLowerCase() !== 'httponly' ||
          attrs.get('samesite')?.toLowerCase() !== 'samesite=strict' ||
          attrs.get('path')?.toLowerCase() !== 'path=/') continue
    } else {
      if (!/^[!#$%&'*+.^_`|~\w-]+=/.test(value)) continue
      value = appCookiePrefix(app) + value
    }
    let path = attrs.get('path')?.slice(5) || '/'
    if (!safeRequestPath(path) || path.includes('?')) continue
    if (app.stripPrefix !== false || !(path === mount || path.startsWith(mount + '/'))) path = mount + path
    attrs.set('path', 'Path=' + path)
    if (secure) attrs.set('secure', 'Secure')
    result.push([value, ...attrs.values()].join('; '))
  }
  return result
}

function downstreamHeaders(headers, target) {
  const drop = omitted(headers)
  const result = Object.create(null)
  const { app, mount, deployment } = target
  for (const [key, value] of Object.entries(headers)) {
    if (drop.has(key) || ['set-cookie2', 'service-worker-allowed', 'clear-site-data', 'x-relay-bridge-secret'].includes(key)) continue
    if (key === 'set-cookie') {
      const scoped = scopedCookies(value, app, mount, deployment.secure)
      if (scoped.length) result[key] = scoped
    } else if (key === 'location') {
      if (value.startsWith('/') && safeRequestPath(value)) {
        result.location = app?.stripPrefix === false && (value === mount || value.startsWith(mount + '/')) ? value : mount + value
      } else if (value.startsWith('./') && safeRequestPath('/' + value.slice(2))) result.location = value
    } else result[key] = value
  }
  return result
}

export function rejectUpgrade(socket, status) {
  const messages = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found',
    429: 'Too Many Requests', 502: 'Bad Gateway', 503: 'Service Unavailable' }
  socket.end(`HTTP/1.1 ${status} ${messages[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  return true
}

export function createProxy(isActive, getBridgeKey) {
  const agent = new Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 8 })
  // agent:false constructs another instance of the gateway's global proxy agent.
  // Upgrades to validated loopback targets need a direct, non-pooling agent.
  const websocketAgent = new Agent({ keepAlive: false })
  const bridge = new BridgeAgent(getBridgeKey)
  const streams = new Map()
  const sockets = new Map()
  let ticker

  function monitor(map, owner, target) {
    map.set(owner, target)
    if (!ticker) {
      ticker = setInterval(() => {
        for (const tracked of [sockets, streams]) {
          for (const [connection, route] of tracked) if (!isActive(route)) connection.destroy()
        }
      }, 300).unref()
    }
    owner.once('close', () => {
      map.delete(owner)
      if (!streams.size && !sockets.size) {
        clearInterval(ticker)
        ticker = undefined
      }
    })
  }

  async function exchange(app, mount, deployment) {
    const token = readPrivate(app.launchTokenFile, 45).match(/^([A-Za-z0-9_-]{43})(?:\r?\n)?$/)?.[1]
    if (!token) throw new Error('Invalid launch credential')
    const response = await new Promise((resolve, reject) => {
      const req = request({ host: app.upstreamHost, port: app.upstreamPort, agent,
        path: '/?token=' + token, headers: { host: deployment.authority }, signal: AbortSignal.timeout(5000) }, resolve)
      req.on('error', reject).end()
    })
    const cookies = scopedCookies(response.headers['set-cookie'], app, mount, deployment.secure)
    response.resume()
    if (response.statusCode !== 303 || response.headers.location !== './' || cookies.length !== 1) {
      throw new Error('DSH session exchange failed')
    }
    return cookies
  }

  async function forward(req, res, target) {
    const { app, deployment, path, upstream, mount } = target
    const headers = upstreamHeaders(req.headers, deployment.authority, app)
    if (!app && target.pluginHash) headers['x-relay-plugin-hash']=target.pluginHash
    const abort = new AbortController()
    res.once('close', () => { if (!res.writableFinished) abort.abort() })
    if (app) monitor(streams, res, target)
    try {
      const upstreamRes = await new Promise((resolve, reject) => {
        const outgoing = request({ host: upstream.host, port: upstream.port, path, method: req.method,
          headers, agent: app ? agent : bridge, signal: abort.signal }, resolve)
        outgoing.setTimeout(app?.timeoutMs ?? 120000, () => outgoing.destroy(new Error('Upstream timeout')))
        outgoing.once('error', reject)
        req.once('error', () => outgoing.destroy())
        req.pipe(outgoing)
      })
      if (app?.authMode === 'dsh-token-exchange' && target.relative === '/' && req.method === 'GET' &&
          upstreamRes.statusCode === 401 && req.headers.accept?.includes('text/html')) {
        upstreamRes.resume()
        res.writeHead(303, { ...noStore, Location: mount + '/login' }).end()
      } else {
        res.writeHead(upstreamRes.statusCode ?? 502, downstreamHeaders(upstreamRes.headers, target))
        res.flushHeaders()
        await pipeline(upstreamRes, res)
      }
    } catch {
      if (!res.headersSent && !res.destroyed) res.writeHead(app ? 502 : 503, noStore).end()
      else res.destroy()
    }
  }

  function upgrade(req, socket, head, target) {
    const { app, deployment, upstream, path } = target
    if (req.headers.upgrade?.toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' ||
        !/^[a-zA-Z0-9+/]{22}==$/.test(req.headers['sec-websocket-key'] ?? '')) return rejectUpgrade(socket, 400)
    let count = 0
    for (const route of sockets.values()) if (route.app.appId === app.appId) count++
    if (count >= 32) return rejectUpgrade(socket, 429)
    monitor(sockets, socket, target)
    const filtered = upstreamHeaders(req.headers, deployment.authority, app)
    const headers = Object.fromEntries(wsHeaders.filter(key => filtered[key] !== undefined).map(key => [key, filtered[key]]))
    const outgoing = request({ host: upstream.host, port: upstream.port, path, agent: websocketAgent,
      headers: { ...headers, connection: 'Upgrade', upgrade: 'websocket' } })
    const deadline = setTimeout(() => outgoing.destroy(new Error('Upgrade timeout')), 10000).unref()
    const cleanup = () => { clearTimeout(deadline); outgoing.destroy() }
    socket.once('close', cleanup)
    socket.on('error', () => socket.destroy())
    outgoing.once('error', () => { if (!socket.destroyed && !socket.writableEnded) rejectUpgrade(socket, 502) })
    outgoing.once('response', response => {
      clearTimeout(deadline)
      response.resume()
      rejectUpgrade(socket, [401, 403, 404].includes(response.statusCode) ? response.statusCode : 502)
    })
    outgoing.once('upgrade', (response, peer, upstreamHead) => {
      clearTimeout(deadline)
      if (socket.destroyed || response.statusCode !== 101 || response.headers.upgrade?.toLowerCase() !== 'websocket') {
        peer.destroy()
        if (!socket.destroyed) rejectUpgrade(socket, 502)
        return
      }
      socket.once('close', () => peer.destroy())
      peer.once('close', () => socket.destroy())
      peer.on('error', () => peer.destroy())
      const lines = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade']
      for (const key of ['sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions']) {
        if (response.headers[key]) lines.push(key + ': ' + response.headers[key])
      }
      socket.write(lines.join('\r\n') + '\r\n\r\n')
      if (upstreamHead.length) socket.write(upstreamHead)
      if (head.length) peer.write(head)
      socket.pipe(peer).pipe(socket)
    })
    outgoing.end()
    return true
  }

  return { exchange, forward, upgrade, close() {
    for (const map of [sockets, streams]) for (const socket of map.keys()) socket.destroy()
    clearInterval(ticker)
    websocketAgent.destroy()
    bridge.destroy()
    agent.destroy()
  } }
}
