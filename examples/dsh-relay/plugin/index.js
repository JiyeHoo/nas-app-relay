import { constants } from 'node:fs'
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { Agent, request } from 'node:http'
import { connect } from 'node:net'
import { isAbsolute } from 'node:path'
import { pipeline } from 'node:stream/promises'

const prefix = '/openclaw/dsh'
const mount = `${prefix}/`
const loginPath = `${mount}login`
const connectPath = `${prefix}-connect`
const muxPath = '/api/remote.mux'
const noStore = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
const hopHeaders = new Set([
  'connection', 'proxy-connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
])
const upgradeHeaders = [
  'host', 'cookie', 'origin', 'sec-fetch-site', 'sec-websocket-key',
  'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions',
]

const loginScript = `
const form = document.querySelector('form')
const key = form.querySelector('input')
const button = form.querySelector('button')
const status = document.querySelector('[role=status]')
form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const credential = key.value.trim()
  key.value = ''
  if (!credential) return
  button.disabled = true
  status.textContent = 'Connecting…'
  try {
    const response = await fetch('${connectPath}', {
      method: 'POST', headers: { Authorization: 'Bearer ' + credential },
      credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    })
    if (response.status === 204) location.replace('${mount}')
    else status.textContent = response.status === 503 ? 'DSH is unavailable.' : 'Connection denied.'
  } catch {
    status.textContent = 'Unable to connect.'
  } finally {
    button.disabled = false
  }
})`
const scriptHash = createHash('sha256').update(loginScript).digest('base64')
const loginPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open DeepSeek Harness</title></head><body>
<main><h1>Open DeepSeek Harness</h1><form>
<label for="gateway-token">OpenClaw gateway token</label>
<input id="gateway-token" type="password" autocomplete="new-password" required>
<button>Connect</button><p role="status"></p>
</form></main><script>${loginScript}</script></body></html>`

function deploymentsByHost(entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('browserOrigins is required')

  const byHost = new Map()
  for (const { origin, portlessHost } of entries) {
    const url = new URL(origin)
    if (origin !== url.origin || !['http:', 'https:'].includes(url.protocol)) {
      throw new Error('Each browser origin must be a canonical HTTP(S) origin')
    }
    if (portlessHost !== undefined && (!url.port || portlessHost !== url.hostname)) {
      throw new Error('A portless alias must match the hostname of an origin with an explicit port')
    }

    const deployment = { origin, authority: url.host, secure: url.protocol === 'https:' }
    const hosts = portlessHost === undefined ? [url.host] : [url.host, portlessHost]
    for (const host of hosts) {
      if (byHost.has(host)) throw new Error('Browser authorities and aliases must be unique')
      byHost.set(host, deployment)
    }
  }
  return byHost
}

function destination(url) {
  const queryStart = url.indexOf('?')
  const pathname = queryStart < 0 ? url : url.slice(0, queryStart)
  const query = queryStart < 0 ? '' : url.slice(queryStart)
  if (pathname !== prefix && !pathname.startsWith(mount)) return undefined
  // Reject paths that an ingress or the upstream could decode into a different route.
  if (/\\|%(?:25|2e|2f|5c)|\/\/|(?:^|\/)\.{1,2}(?:\/|$)/i.test(pathname)) return undefined
  if (new URLSearchParams(query).has('token')) return undefined
  if (pathname === prefix) return { redirect: mount + query }

  const upstreamPath = pathname.slice(prefix.length)
  let decoded
  try {
    decoded = decodeURIComponent(upstreamPath)
  } catch {
    return undefined
  }
  if (decoded === '/connect' || decoded.startsWith('/connect/')) return undefined
  return { upstreamPath, url: upstreamPath + query }
}

function originAllowed(req, deployment) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin !== undefined) return origin === deployment.origin
  return req.method === 'GET' || req.method === 'HEAD'
}

function droppedHeaders(headers) {
  const connection = String(headers.connection ?? '').split(',').map((name) => name.trim().toLowerCase())
  return new Set([...hopHeaders, ...connection])
}

function upstreamHeaders(headers, authority) {
  const omitted = droppedHeaders(headers)
  const result = { host: authority }
  for (const [name, value] of Object.entries(headers)) {
    if (omitted.has(name) || value === undefined || name === 'host' || name === 'authorization' ||
        name === 'forwarded' || name.startsWith('x-forwarded-') || name.startsWith('x-openclaw-')) continue
    if (name === 'cookie') {
      const nativeCookies = String(value).split(';').map((item) => item.trim())
        .filter((item) => /^dsh-auth-[\w-]+=/.test(item))
      if (nativeCookies.length) result.cookie = nativeCookies.join('; ')
    } else {
      result[name] = value
    }
  }
  if (typeof headers.origin === 'string') result.origin = headers.origin
  return result
}

function scopedCookies(cookies = [], secure) {
  return cookies.flatMap((cookie) => {
    if (!/^dsh-auth-[\w-]+=/.test(cookie) || /;\s*Domain=/i.test(cookie) ||
        !/;\s*HttpOnly(?:;|$)/i.test(cookie) || !/;\s*SameSite=Strict(?:;|$)/i.test(cookie) ||
        !/;\s*Path=\/(?=;|$)/i.test(cookie)) return []
    const scoped = cookie.replace(/;\s*Path=\/(?=;|$)/i, `; Path=${mount}`)
    return [secure && !/;\s*Secure(?:;|$)/i.test(scoped) ? `${scoped}; Secure` : scoped]
  })
}

function downstreamHeaders(headers, secure) {
  const omitted = droppedHeaders(headers)
  const result = {}
  for (const [name, value] of Object.entries(headers)) {
    if (omitted.has(name) || value === undefined) continue
    if (name === 'set-cookie') {
      const cookies = scopedCookies(value, secure)
      if (cookies.length) result[name] = cookies
    } else if (name === 'location') {
      if (value.startsWith('/') && !value.startsWith('//')) result[name] = prefix + value
      else if (value.startsWith('./') && !value.includes('..')) result[name] = value
    } else {
      result[name] = value
    }
  }
  return result
}

async function launchToken(path) {
  const uid = process.getuid?.()
  if (uid === undefined || constants.O_NOFOLLOW === undefined) throw new Error('POSIX token-file checks required')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stats = await file.stat()
    if (!stats.isFile() || stats.uid !== uid || (stats.mode & 0o7777) !== 0o600 || stats.size < 43 || stats.size > 45) {
      throw new Error('Invalid token file')
    }
    const buffer = Buffer.alloc(46)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    const match = /^([A-Za-z0-9_-]{43})(?:\r?\n)?$/.exec(buffer.subarray(0, bytesRead).toString('utf8'))
    if (!match) throw new Error('Invalid token file')
    return match[1]
  } finally {
    await file.close()
  }
}

function postHasNoBody(req) {
  return req.headers['transfer-encoding'] === undefined &&
    (req.headers['content-length'] === undefined || req.headers['content-length'] === '0')
}

function showLogin(req, res) {
  res.writeHead(200, {
    ...noStore,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  }).end(req.method === 'HEAD' ? undefined : loginPage)
}

function rejectUpgrade(socket, status, message) {
  socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  return true
}

export default {
  id: 'dsh-native-browser',
  register(api) {
    const { upstreamPort = 3080, browserOrigins, launchTokenFile } = api.pluginConfig ?? {}
    if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535) throw new Error('Invalid upstreamPort')
    if (typeof launchTokenFile !== 'string' || !isAbsolute(launchTokenFile)) throw new Error('launchTokenFile must be absolute')
    const deployments = deploymentsByHost(browserOrigins)
    const agent = new Agent({ keepAlive: true, maxSockets: 8 })
    const sockets = new Set()

    function dial(path, { method = 'GET', headers, body, signal, timeout }) {
      return new Promise((resolve, reject) => {
        const upstream = request({ host: '127.0.0.1', port: upstreamPort, agent, path, method, headers, signal }, resolve)
        upstream.once('error', reject)
        upstream.setTimeout(timeout, () => upstream.destroy(new Error('DSH upstream timed out')))
        if (body === undefined) upstream.end()
        else {
          body.once('error', (error) => upstream.destroy(error))
          body.pipe(upstream)
        }
      })
    }

    api.registerService({
      id: 'dsh-native-browser',
      start() {},
      stop() {
        for (const socket of sockets) socket.destroy()
        agent.destroy()
      },
    })

    api.registerHttpRoute({
      path: connectPath,
      match: 'exact',
      auth: 'gateway',
      async handler(req, res) {
        const deployment = deployments.get(req.headers.host)
        if (req.method !== 'POST') {
          res.writeHead(405, { ...noStore, Allow: 'POST' }).end()
        } else if (!deployment || req.url !== connectPath || !originAllowed(req, deployment)) {
          res.writeHead(403, noStore).end()
        } else if (!postHasNoBody(req)) {
          res.writeHead(400, noStore).end()
        } else {
          try {
            const token = await launchToken(launchTokenFile)
            const upstream = await dial(`/?token=${token}`, {
              headers: { host: deployment.authority }, signal: AbortSignal.timeout(5000), timeout: 5000,
            })
            upstream.resume()
            const cookies = scopedCookies(upstream.headers['set-cookie'], deployment.secure)
            if (upstream.statusCode !== 303 || upstream.headers.location !== './' || cookies.length !== 1) {
              res.writeHead(503, noStore).end()
            } else {
              res.writeHead(204, { ...noStore, 'Set-Cookie': cookies }).end()
            }
          } catch {
            res.writeHead(503, noStore).end()
          }
        }
        return true
      },
    })

    api.registerHttpRoute({
      path: prefix,
      match: 'prefix',
      auth: 'plugin',
      async handler(req, res) {
        const deployment = deployments.get(req.headers.host)
        const path = destination(req.url ?? '')
        if (!deployment || !path) res.writeHead(404, noStore).end()
        else if (!originAllowed(req, deployment)) res.writeHead(403, noStore).end()
        else if (path.redirect) res.writeHead(307, { ...noStore, Location: path.redirect }).end()
        else if (req.url === loginPath && (req.method === 'GET' || req.method === 'HEAD')) showLogin(req, res)
        else {
          const abort = new AbortController()
          res.once('close', () => { if (!res.writableFinished) abort.abort() })
          try {
            const upstream = await dial(path.url, {
              method: req.method, headers: upstreamHeaders(req.headers, deployment.authority),
              body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req,
              signal: abort.signal, timeout: 120000,
            })
            if (path.upstreamPath === '/' && req.method === 'GET' && upstream.statusCode === 401 &&
                req.headers.accept?.includes('text/html')) {
              upstream.resume()
              res.writeHead(303, { ...noStore, Location: loginPath }).end()
            } else {
              res.writeHead(upstream.statusCode ?? 502, downstreamHeaders(upstream.headers, deployment.secure))
              await pipeline(upstream, res)
            }
          } catch {
            if (res.destroyed) return true
            if (res.headersSent) res.destroy()
            else res.writeHead(502, noStore).end()
          }
        }
        return true
      },
      handleUpgrade(req, socket, head) {
        const deployment = deployments.get(req.headers.host)
        const path = destination(req.url ?? '')
        if (!deployment || path?.upstreamPath !== muxPath || req.method !== 'GET') {
          return rejectUpgrade(socket, 404, 'Not Found')
        }
        if (req.headers.origin !== deployment.origin || !originAllowed(req, deployment)) {
          return rejectUpgrade(socket, 403, 'Forbidden')
        }
        if (req.headers.upgrade?.toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' ||
            typeof req.headers['sec-websocket-key'] !== 'string') {
          return rejectUpgrade(socket, 400, 'Bad Request')
        }
        if (sockets.size >= 32) return rejectUpgrade(socket, 503, 'Service Unavailable')

        const filtered = upstreamHeaders(req.headers, deployment.authority)
        const headers = upgradeHeaders.flatMap((name) => {
          const value = filtered[name]
          return value === undefined ? [] : [`${name}: ${value}`]
        })
        const upstream = connect({ host: '127.0.0.1', port: upstreamPort })
        sockets.add(upstream)
        upstream.once('close', () => {
          sockets.delete(upstream)
          if (!socket.writableEnded && !socket.destroyed) socket.end()
        })
        upstream.once('error', () => socket.destroy())
        socket.once('close', () => upstream.destroy())
        socket.on('error', () => upstream.destroy())
        upstream.setTimeout(10000, () => upstream.destroy(new Error('DSH WebSocket handshake timed out')))
        upstream.once('data', () => upstream.setTimeout(0))
        upstream.once('connect', () => {
          upstream.write([
            `GET ${path.url} HTTP/1.1`, ...headers, 'Connection: Upgrade', 'Upgrade: websocket', '', '',
          ].join('\r\n'))
          if (head.length) upstream.write(head)
          socket.pipe(upstream).pipe(socket)
        })
        return true
      },
    })
  },
}
