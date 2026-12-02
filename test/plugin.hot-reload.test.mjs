import test from 'node:test'
import assert from 'node:assert/strict'
import http, { Agent, createServer, request } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { channel } from 'node:diagnostics_channel'
import { mkdtempSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createServer as createDaemon } from '../packages/daemon/server.mjs'
import { challengePath, confirmPath } from '../packages/core/bridge-proof.mjs'
import plugin from '../packages/plugin/index.js'
import { upgradeDiagnostics } from '../packages/plugin/upgrade-diagnostics.mjs'
import { createStore } from '../packages/core/state-store.mjs'
import { writePrivate } from '../packages/core/atomic-fs.mjs'

const appsPath = '/openclaw/apps'
const consolePath = '/openclaw/console'
const authPath = '/openclaw/relay-auth'

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

function openWebSocket(port, path, headers, agent = http.globalAgent) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, agent,
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64'), ...headers } })
    req.once('upgrade', (res, socket) => resolve({ status: res.statusCode, socket }))
    req.once('response', res => { res.resume(); resolve({ status: res.statusCode }) })
    req.once('error', reject).end()
  })
}

// Only the mock gateway owns this fixture credential. The plugin receives the
// same externally authenticated route dispatch contract as the actual SDK.
async function fixture(t, { legacy = false, logger } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'relay-gateway-'))
  const delegated = []
  const routes = []
  let service
  const gatewayKey = randomBytes(24).toString('hex')
  const token = randomBytes(32).toString('base64url')
  const nativeValue = 'dsh-auth-fixture=' + randomBytes(12).toString('hex')
  const upstream = createServer((req, res) => {
    if (req.url === '/?token=' + token) {
      res.writeHead(303, { Location: './', 'Set-Cookie': nativeValue + '; Path=/; SameSite=Strict; HttpOnly' }).end()
    } else if (req.url === '/') {
      res.writeHead(req.headers.cookie === nativeValue ? 200 : 401).end()
    } else {
      res.writeHead(200, { 'Set-Cookie': ['ui=snow; Path=/; HttpOnly', 'bad=1; Domain=local; Path=/'] })
      res.end(JSON.stringify({ url: req.url, headers: req.headers }))
    }
  })
  const peers = new Set()
  upstream.on('upgrade', (req, socket) => {
    peers.add(socket)
    socket.once('close', () => peers.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.on('end', () => socket.end())
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    const chunks = []
    socket.on('data', chunk => {
      chunks.push(chunk)
      const frame = Buffer.concat(chunks)
      if (frame.length < 6 || frame.length < 6 + (frame[1] & 127)) return
      const body = Buffer.from(frame.subarray(6, 6 + (frame[1] & 127)))
      for (let i = 0; i < body.length; i++) body[i] ^= frame[2 + (i % 4)]
      socket.write(Buffer.concat([Buffer.from([0x81, body.length]), body]))
      chunks.length = 0
    })
  })
  const upstreamPort = await listen(upstream)
  function routeFor(path) {
    const pathname = path.split('?')[0]
    return routes.find(route => pathname === route.path || (route.match === 'prefix' && pathname.startsWith(route.path + '/')))
  }
  const gateway = createServer(async (req, res) => {
    const route = routeFor(req.url)
    if (!route) return res.writeHead(404).end()
    if (route.auth === 'gateway' && req.headers.authorization !== 'Bearer ' + gatewayKey) return res.writeHead(401).end()
    delegated.push(route.path)
    await route.handler(req, res)
  })
  gateway.on('upgrade', (req, socket, head) => routeFor(req.url)?.handleUpgrade?.(req, socket, head) || socket.destroy())
  const port = await listen(gateway)
  const origin = 'http://127.0.0.1:' + port
  const store = createStore(root, {lanOrigin:origin})
  const daemon = createDaemon(store)
  const daemonPort = await listen(daemon)
  store.update(({config})=>{ config.daemon.port=daemonPort })
  const received = []
  daemon.prependListener('request',(req,res)=>{
    const record={url:req.url,headers:req.headers,socket:req.socket}
    received.push(record)
    res.once('finish',()=>{
      record.nonce=res.getHeader('x-relay-nonce')
      record.proof=res.getHeader('x-relay-proof')
    })
  })
  const tokenFile = join(root, 'state', 'secrets', 'native.token')
  writePrivate(tokenFile, token)
  function app(id, mode, extra = {}) {
    return { id, managementMode: 'relay-only', runtime: { bindHost: '127.0.0.1', port: upstreamPort, launchTokenFile: tokenFile },
      routing: { slug: id, mountPath: appsPath + '/' + id, authMode: mode, stripPrefix: true,
        enabledChannels: { lan: true, mobile: true }, websocketPaths: ['/socket'], ...extra } }
  }
  store.update(({ apps }) => apps.push(app('dsh', 'dsh-token-exchange', { legacyAlias: legacy ? '/openclaw/dsh' : null }),
    app('board', 'relay-gateway-session'), app('native', 'app-native-only')))
  plugin.register({ logger, pluginConfig: { relayRoot: root, legacyDshMount: legacy },
    registerHttpRoute(route) { routes.push(route) }, registerService(s) { service = s } })
  t.after(async () => {
    service.stop()
    for (const socket of peers) socket.destroy()
    for (const server of [gateway, upstream, daemon]) server.closeAllConnections()
    await Promise.all([gateway, upstream, daemon].map(server => new Promise(resolve => server.close(resolve))))
    rmSync(root, { recursive: true, force: true })
  })
  const post = { method: 'POST', headers: { origin, authorization: 'Bearer ' + gatewayKey } }
  function send(path, options = {}) {
    return new Promise((resolve, reject) => {
      const outgoing = request({ host: '127.0.0.1', port, path, ...options }, res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }))
      })
      outgoing.once('error', reject).end(options.body)
    })
  }
  return { store, origin, port, post, send, delegated, routes, tokenFile, nativeValue, app, peers, received, daemon, daemonPort }
}

test('gateway mediates login, validates browser origin and scopes the console bridge', async t => {
  const { send, origin, post, delegated, routes, store, received } = await fixture(t)
  assert.deepEqual(routes.map(({ path, auth }) => [path, auth]), [[authPath, 'gateway'], [consolePath, 'plugin'], [appsPath, 'plugin']])
  const login = await send(consolePath + '/login')
  assert.match(login.body, /Gateway 访问令牌/)
  assert.equal(login.headers['x-relay-revision'], String(store.routes().revision))
  assert.match(login.headers['content-security-policy'], /script-src 'sha256-/)
  assert.equal((await send(consolePath + '/', { headers: { accept: 'text/html' } })).headers.location, consolePath + '/login')
  assert.equal((await send(consolePath + '/api/v1/apps')).status, 401)
  assert.equal((await send(authPath + '/console-login', { method: 'POST', headers: { origin } })).status, 401)
  assert.ok(!delegated.includes(authPath))
  assert.equal((await send(authPath + '/console-login', { ...post, headers: { ...post.headers, origin: 'http://invalid.local' } })).status, 403)
  assert.equal((await send(consolePath + '/login', { headers: { host: 'unknown.local' } })).status, 404)
  assert.equal((await send(consolePath + '/login', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  const auth = await send(authPath + '/console-login', post)
  assert.equal(auth.status, 204)
  const session = auth.headers['set-cookie'][0]
  assert.match(session, /Path=\/openclaw\/console\/; HttpOnly; SameSite=Strict/)
  const cookie = session.split(';')[0]
  const proxied = await send(consolePath + '/api/v1/apps', { headers: { cookie, authorization: 'discard', 'x-relay-bridge-secret': 'discard' } })
  assert.equal(proxied.status,200)
  assert.equal(JSON.parse(proxied.body).apps.length,3)
  assert.deepEqual(received.map(item=>item.url),[challengePath,confirmPath,'/api/v1/apps'])
  assert.equal(new Set(received.map(item=>item.socket)).size,1)
  for (const record of received) {
    assert.equal(record.headers['x-relay-bridge-secret'],undefined)
    assert.equal(record.headers.authorization,undefined)
    assert.equal(record.headers.cookie,undefined)
  }
  assert.equal((await send(consolePath+'/api/v1/system/config',{headers:{cookie}})).status,200)
  assert.equal(received.filter(item=>item.url===challengePath).length,1)
  assert.equal((await send(consolePath + '/api/v1/apps', { method: 'POST', headers: { cookie } })).status, 403)
  assert.equal((await send(appsPath + '/board/details', { headers: { cookie } })).status, 401)
  const logout = await send(consolePath + '/api/v1/auth/logout', { method: 'POST', headers: { origin, cookie } })
  assert.match(logout.headers['set-cookie'][0], /Max-Age=0/)
})

test('a replacement listener on the same port sees only a fresh challenge; restoring the daemon reauthenticates', async t => {
  const {send,post,origin,daemon,daemonPort,received,store}=await fixture(t)
  const auth=await send(authPath+'/console-login',post)
  const cookie=auth.headers['set-cookie'][0].split(';')[0]
  // server.close() can finish before the gateway processes FIN on its pooled socket.
  const starts = channel('http.client.request.start')
  let bridgeSocket
  function captureBridgeSocket({ request }) {
    if (request.path === '/api/v1/apps' && request.socket?.remotePort === daemonPort) bridgeSocket = request.socket
  }
  starts.subscribe(captureBridgeSocket)
  try {
    assert.equal((await send(consolePath+'/api/v1/apps',{headers:{cookie}})).status,200)
  } finally {
    starts.unsubscribe(captureBridgeSocket)
  }
  assert.ok(bridgeSocket)
  const oldProof=received.find(record=>record.url===challengePath)
  assert.ok(oldProof.nonce && oldProof.proof)
  await Promise.all([
    bridgeSocket.closed || once(bridgeSocket, 'close', { signal: AbortSignal.timeout(10_000) }),
    new Promise(resolve=>daemon.close(resolve)),
  ])
  const observed=[]
  const other=createServer(async (req,res)=>{
    const chunks=[]
    for await (const chunk of req) chunks.push(chunk)
    observed.push({url:req.url,headers:req.headers,body:Buffer.concat(chunks).toString()})
    res.writeHead(204,{'X-Relay-Nonce':oldProof.nonce,'X-Relay-Proof':oldProof.proof}).end()
  })
  other.listen(daemonPort,'127.0.0.1')
  await once(other,'listening')
  try {
    const settings=JSON.stringify({channels:{lan:{origin:'http://private-settings.local:8080'}}})
    const result=await send(consolePath+'/api/v1/system/config',{
      method:'PATCH',headers:{cookie,origin,'content-type':'application/json'},body:settings,
    })
    assert.equal(result.status,503)
    assert.deepEqual(observed.map(record=>record.url),[challengePath])
    assert.equal(observed[0].body,'')
    assert.notEqual(observed[0].headers['x-relay-nonce'],oldProof.headers['x-relay-nonce'])
    assert.equal(observed[0].headers['x-relay-proof'],undefined)
    const wire=JSON.stringify(observed)
    for (const secret of [store.key('internal-bridge'),cookie,'private-settings.local','/api/v1/']) assert.ok(!wire.includes(secret))
  } finally {
    other.closeAllConnections()
    await new Promise(resolve=>other.close(resolve))
  }
  daemon.listen(daemonPort,'127.0.0.1')
  await once(daemon,'listening')
  assert.equal((await send(consolePath+'/api/v1/apps',{headers:{cookie}})).status,200)
  assert.equal(received.filter(record=>record.url===challengePath).length,2)
})

test('DSH exchanges an owner-only file for a scoped native cookie on each mount', async t => {
  const { send, post, nativeValue, tokenFile } = await fixture(t, { legacy: true })
  for (const [mount, endpoint] of [[appsPath + '/dsh', authPath + '/connect/dsh'], ['/openclaw/dsh', '/openclaw/dsh-connect']]) {
    assert.equal((await send(mount + '/', { headers: { accept: 'text/html' } })).headers.location, mount + '/login')
    const auth = await send(endpoint, post)
    assert.equal(auth.status, 204)
    const [cookie] = auth.headers['set-cookie']
    assert.ok(cookie.includes('Path=' + mount + '/;'))
    assert.equal(cookie.split(';')[0], nativeValue)
    assert.equal((await send(mount + '/', { headers: { cookie: 'unrelated=b; ' + nativeValue } })).status, 200)
    assert.equal((await send(mount + '/?token=unused')).status, 404)
    assert.equal((await send(mount + '/connect')).status, 404)
  }
  chmodSync(tokenFile, 0o644)
  assert.equal((await send(authPath + '/connect/dsh', post)).status, 503)
})

test('native and relay applications preserve scoped upstream cookies without forwarding Gateway cookies', async t => {
  const { send, post } = await fixture(t)
  for (const id of ['board', 'native']) {
    const mount = appsPath + '/' + id
    let cookie = ''
    if (id === 'board') {
      assert.equal((await send(mount + '/hello')).status, 401)
      cookie = (await send(authPath + '/connect/' + id, post)).headers['set-cookie'][0].split(';')[0]
    }
    const one = await send(mount + '/hello', { headers: { cookie: cookie + '; gateway=private', authorization: 'private', 'x-relay-bridge-secret': 'private' } })
    assert.equal(one.status, 200)
    const headers = JSON.parse(one.body).headers
    for (const key of ['cookie', 'authorization', 'x-relay-bridge-secret']) assert.equal(headers[key], undefined)
    const scoped = one.headers['set-cookie']
    assert.equal(scoped.length, 1)
    assert.ok(scoped[0].includes('Path=' + mount + '/'))
    const two = await send(mount + '/hello', { headers: { cookie: scoped[0].split(';')[0] + '; ' + cookie } })
    assert.equal(JSON.parse(two.body).headers.cookie, 'ui=snow')
  }
})

test('gateway hot-loads added apps and channel switches and preserves a valid snapshot on invalid JSON', async t => {
  const { store, send, app } = await fixture(t)
  assert.equal((await send(appsPath + '/another/hello')).status, 404)
  store.update(({ apps }) => apps.push(app('another', 'app-native-only')))
  await wait(300)
  const path = appsPath + '/another/hello'
  assert.equal((await send(path)).status, 200)
  store.update(({ apps }) => { apps.find(item => item.id === 'another').routing.enabledChannels.mobile = false })
  await wait(300)
  assert.equal((await send(path, { headers: { host: '127.0.0.1:5050' } })).status, 404)
  assert.equal((await send(path)).status, 200)
  writePrivate(join(store.root, 'state/routes.json'), '{')
  await wait(300)
  assert.equal((await send(path)).status, 200)
  assert.equal((await send(path, { headers: { host: '127.0.0.1:5050' } })).status, 404)
})

test('WebSocket requires app session, exact Origin and allowlisted path; a channel switch closes the tunnel', async t => {
  const { store, port, origin, send, post, peers } = await fixture(t)
  const cookie = (await send(authPath + '/connect/board', post)).headers['set-cookie'][0].split(';')[0]
  const open = (relative, headers = {}) => openWebSocket(port, appsPath + '/board' + relative, { cookie, origin, ...headers })
  assert.equal((await open('/missing')).status, 404)
  assert.equal((await open('/socket', { cookie: '' })).status, 401)
  assert.equal((await open('/socket', { origin: 'http://other.local' })).status, 403)
  const { status, socket } = await open('/socket')
  assert.equal(status, 101)
  const message = Buffer.from('hello')
  const mask = randomBytes(4)
  const frame = Buffer.from(message)
  for (let i = 0; i < frame.length; i++) frame[i] ^= mask[i % 4]
  socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | frame.length]), mask, frame]))
  const [reply] = await once(socket, 'data', { signal: AbortSignal.timeout(2000) })
  assert.equal(reply[0], 0x81)
  assert.deepEqual(reply.subarray(2), message)
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(2000) })
  store.update(({ apps }) => { apps.find(item => item.id === 'board').routing.enabledChannels.lan = false })
  await closed
  for (let i = 0; i < 30 && peers.size; i++) await wait(10)
  assert.equal(peers.size, 0)
})

test('DSH WebSocket connects directly to loopback when the gateway installs an outbound proxy agent', async t => {
  const { port, origin, send, post, peers } = await fixture(t)
  const cookie = (await send(authPath + '/connect/dsh', post)).headers['set-cookie'][0].split(';')[0]
  class GatewayProxyAgent extends Agent {
    constructor(options) {
      if (!options) throw new TypeError('Proxy configuration required')
      super(options)
    }
    addRequest() { throw new Error('Loopback must use a direct connection') }
  }
  const originalAgent = http.globalAgent
  const proxyAgent = new GatewayProxyAgent({})
  http.globalAgent = proxyAgent
  try {
    const { status, socket } = await openWebSocket(port, appsPath + '/dsh/socket', { origin, cookie }, originalAgent)
    assert.equal(status, 101)
    assert.equal(peers.size, 1)
    const closed = once([...peers][0], 'close', { signal: AbortSignal.timeout(2000) })
    socket.end()
    await closed
    assert.equal(peers.size, 0)
  } finally {
    http.globalAgent = originalAgent
    proxyAgent.destroy()
  }
})

test('unexpected synchronous upgrades return 503 and record only the stage and plugin frame', async t => {
  const warnings = []
  const { routes } = await fixture(t, { logger: { warn: line => warnings.push(line) } })
  const route = routes.find(route => route.path === appsPath)
  const req = { get url() { throw Object.assign(new TypeError('fixture private value'), { code: 'ERR_INVALID_ARG_TYPE' }) } }
  const replies = []
  const socket = { end: wire => replies.push(wire) }
  for (let i = 0; i < 2; i++) assert.equal(route.handleUpgrade(req, socket, Buffer.alloc(0)), true)
  for (const reply of replies) assert.match(reply, /^HTTP\/1\.1 503 .*\r\nConnection: close\r\nContent-Length: 0\r\n\r\n$/)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /^nas-app-relay: WebSocket upgrade failed stage=validate-request name=TypeError code=ERR_INVALID_ARG_TYPE source=index\.js:\d+$/)
})

test('upgrade diagnostics suppress unknown fields and external frames and throttle each reason for a minute', () => {
  const warnings = []
  let time = 0
  const report = upgradeDiagnostics(line => warnings.push(line), () => time)
  const error = { name: 'private-name', code: 'PRIVATE_CODE', stack: 'private-message\n    at f (/external/plugin/proxy.mjs:7:8)' }
  report('open-upstream', error)
  time = 59_999
  report('open-upstream', error)
  report('verify-session', error)
  time = 60_000
  report('open-upstream', error)
  const stages = ['open-upstream', 'verify-session', 'open-upstream']
  assert.deepEqual(warnings, stages.map(stage => `nas-app-relay: WebSocket upgrade failed stage=${stage} name=unknown code=unknown source=unknown`))
})
