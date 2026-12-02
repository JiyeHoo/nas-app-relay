import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer as httpServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { writeJson } from '../packages/core/atomic-fs.mjs'
import { createStore } from '../packages/core/state-store.mjs'
import { createServer } from '../packages/daemon/server.mjs'
import { createServices } from '../packages/daemon/services.mjs'
import plugin from '../packages/plugin/index.js'

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'relay-custom-web-'))
  const routes = []
  let service
  const gateway = httpServer(async (req, res) => {
    const route = routes.find(item => req.url === item.path || req.url.startsWith(item.path + '/'))
    if (!route) return res.writeHead(404).end()
    if (route.auth === 'gateway' && req.headers.authorization !== 'Bearer fixture-owner') return res.writeHead(401).end()
    await route.handler(req, res)
  })
  const origin = 'http://127.0.0.1:' + await listen(gateway)
  const configPath = join(root, 'openclaw.json')
  writeJson(configPath, {gateway:{port:17123}, browser:{profiles:{fixture:{cdpPort:17777}}}})
  const store = createStore(root, {lanOrigin:origin, configPath})
  const services = createServices(store)
  const daemon = createServer(store, services)
  const daemonPort = await listen(daemon)
  store.update(({config}) => { config.daemon.port = daemonPort })
  plugin.register({pluginConfig:{relayRoot:root}, registerHttpRoute:r => routes.push(r), registerService:s => {service = s}})
  let respond = (_req,res) => res.writeHead(200, {'content-type':'text/html'}).end('<p>hello</p>')
  const visits = []
  const upstream = httpServer((req, res) => {
    visits.push({method:req.method, path:req.url, headers:req.headers})
    respond(req, res)
  })
  const port = await listen(upstream)
  t.after(async () => {
    await service.stop()
    for (const server of [gateway, daemon, upstream]) {
      server.closeAllConnections()
      if (server.listening) await new Promise(resolve => server.close(resolve))
    }
    await services.close()
    rmSync(root, {recursive:true,force:true})
  })
  const send = (path, options = {}) => fetch(origin + path, {redirect:'manual', ...options})
  async function login(path) {
    const res = await send('/openclaw/relay-auth/' + path, {method:'POST', headers:{origin,authorization:'Bearer fixture-owner'}})
    assert.equal(res.status, 204)
    return res.headers.get('set-cookie').split(';')[0]
  }
  const cookie = await login('console-login')
  function api(path, body, method = 'POST', headers = {}) {
    return send('/openclaw/console/api/v1' + path, {
      method, headers:{origin,cookie,'content-type':'application/json', ...headers}, ...(body && {body:JSON.stringify(body)}),
    })
  }
  async function published() {
    const until = Date.now() + 5000, revision = String(store.routes().revision)
    while (Date.now() < until) {
      const res = await send('/openclaw/console/login')
      await res.body.cancel()
      if (res.headers.get('x-relay-revision') === revision) return
      await wait(75)
    }
    assert.fail('gateway did not load the published revision')
  }
  return {api,send,login,origin,port,store,visits,upstream,published,reply:fn => {respond = fn}}
}

test('custom homepage preflight accepts only a selected loopback port, caps HTML and never fetches assets or redirects', async t => {
  const {api,port,store,visits,reply} = await fixture(t)
  assert.equal((await api('/apps/probe',{port},'POST',{cookie:''})).status, 401)
  assert.equal((await api('/apps/probe',{port},'POST',{origin:'https://elsewhere.invalid'})).status, 403)
  for (const input of [{host:'192.0.2.1',port}, {url:'http://localhost',port}, {path:'/private',port},
    {method:'PATCH',port}, {port:[port]}, {port:1023}, {port:65536}, {port:String(port)}]) {
    assert.equal((await api('/apps/probe',input)).status, 400)
  }
  for (const reserved of [store.config().daemon.port, Number(new URL(store.config().channels.lan.origin).port),
    5050, 17123, 17125, 17777, 18789, 9229, 2375]) {
    assert.equal((await api('/apps/probe',{port:reserved})).status, 409)
  }
  assert.equal(visits.length, 0)
  function page(html) { reply((_req,res) => res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}).end(html)) }
  page('<html><script defer src="/bundle.js"></script><link href="/theme.css">')
  const first = await api('/apps/probe', {port}, 'POST', {authorization:'Bearer fixture-extra','x-private-fixture':'private'})
  assert.equal(first.status, 200)
  const report = await first.json()
  assert.equal(report.httpStatus, 200)
  assert.equal(report.warnings[0].code, 'SUBPATH_ABSOLUTE_ASSETS_WARNING')
  assert.ok(!JSON.stringify(report).includes('bundle.js'))
  const incompatible = ['<base href="/"><script src="bundle.js"></script>',
    '<base href="./"><link href="/theme.css">',
    '<base href="/openclaw/apps/notes/"><script src="/bundle.js"></script>',
    '<img alt="cover" src="/photos/one.jpg">', '<source src="/music/song.ogg">',
    '<source srcset="./small.webp 1x, /large.webp 2x">',
    '<img src="/openclaw/apps/another/image.png">']
  for (const html of incompatible) {
    page(html)
    const result = await (await api('/apps/probe',{port,slug:'notes'})).json()
    assert.equal(result.warnings[0].code, 'SUBPATH_ABSOLUTE_ASSETS_WARNING')
  }
  const compatible = ['<script src="//cdn.invalid/a"></script><link href="./theme.css">',
    '<base href="/openclaw/apps/notes/"><img src="/openclaw/apps/notes/cover.jpg">',
    '<base href="./"><img srcset="small.webp 1x, //cdn.invalid/large.webp 2x">',
    '<!-- <script src="/unused"></script> -->',
    'x'.repeat(65536) + '<script src="/after-limit"></script>']
  for (const html of compatible) {
    page(html)
    assert.deepEqual((await (await api('/apps/probe', {port,slug:'notes'})).json()).warnings, [])
  }
  reply((_req,res) => res.writeHead(302, {location:'/private'}).end())
  const redirected = await (await api('/apps/probe',{port})).json()
  assert.equal(redirected.httpStatus, 302)
  assert.equal(redirected.warnings[0].code, 'SUBPATH_NOT_CHECKED')
  for (const visit of visits) {
    assert.equal(visit.path,'/')
    assert.equal(visit.method,'GET')
    assert.deepEqual(Object.keys(visit.headers).sort(), ['accept','accept-encoding','connection','host'])
    assert.equal(visit.headers.host,'127.0.0.1:' + port)
  }
  assert.equal(visits.length, 2 + compatible.length + incompatible.length)
  reply((_req,res) => {
    res.writeHead(200, {'content-type':'text/html'})
    res.write('x'.repeat(65536)) // No EOF: the byte limit alone must finish this request.
  })
  assert.equal((await api('/apps/probe',{port})).status,200)
  reply((_req,res) => {
    res.writeHead(200, {'content-type':'text/html'})
    res.write('<head>') // A partial homepage must time out.
  })
  assert.equal((await api('/apps/probe',{port})).status,422)
  reply((_req,res) => res.writeHead(500).end())
  assert.equal((await api('/apps/adopt', {mode:'custom',slug:'offline',name:'已停止',port})).status, 422)
  assert.deepEqual(store.apps(),[])
})

test('trusted custom registration hot-publishes, enforces per-instance cookies and safely unlinks the external service', async t => {
  const {api,send,login,port,store,visits,upstream,published,reply} = await fixture(t)
  const fields = {name:'家庭笔记',slug:'notes',icon:'notes',port}
  for (const mixed of [fields, {...fields,mode:'other'}, {...fields,mode:'readonly',id:'dsh'},
    {...fields,mode:'custom',id:'dsh'}, {mode:'readonly',id:'notes'}]) {
    assert.equal((await api('/apps/adopt',mixed)).status,400)
  }
  assert.equal(visits.length,0)
  const payload = {mode:'custom',...fields}
  const mount = '/openclaw/apps/notes'
  const first = await api('/apps/adopt',payload)
  assert.equal(first.status, 201)
  const {app} = await first.json()
  assert.equal(app.icon, 'notes')
  assert.equal(app.managementMode,'relay-only')
  assert.equal(app.routing.authMode,'relay-gateway-session')
  assert.deepEqual(app.routing.enabledChannels,{lan:true,mobile:false})
  assert.equal((await api('/apps/adopt',payload)).status,409)
  assert.equal((await api('/apps/adopt',{...payload,slug:'alias'})).status,409)
  assert.equal((await api('/apps/adopt',{...payload,host:'192.0.2.1'})).status,400)
  assert.equal((await api('/apps/adopt',{...payload,slug:'../console'})).status,400)
  assert.equal((await api('/apps/adopt',{...payload,websocketPaths:['/*']})).status,400)
  assert.equal((await api('/apps/notes/stop',{})).status,409)
  assert.equal((await (await api('/apps',null,'GET')).json()).apps[0].status,'running')
  await published()
  assert.equal((await send(mount+'/')).status,401)
  const oldSession = await login('connect/notes')
  reply((_req,res) => res.writeHead(200, {'content-type':'text/html','Set-Cookie':'upstream=fixture; Path=/; HttpOnly'}).end('<p>notes</p>'))
  const opened = await send(mount + '/', {headers:{cookie:oldSession}})
  assert.equal(opened.status,200)
  assert.equal(await opened.text(),'<p>notes</p>')
  assert.equal(visits.at(-1).headers.cookie,undefined)
  const oldCookie = opened.headers.get('set-cookie').split(';')[0]
  assert.ok(opened.headers.get('set-cookie').includes('Path=' + mount + '/'))
  assert.equal((await api('/routes/notes',{enabledChannels:{lan:false}},'PATCH')).status,200)
  await published()
  assert.equal((await send(mount+'/',{headers:{cookie:oldSession}})).status,404)
  assert.equal((await api('/apps/notes',{purgeData:true},'DELETE')).status,200)
  assert.deepEqual(store.routes().apps,[])
  assert.ok(upstream.listening)
  assert.equal((await api('/apps/adopt',payload)).status,201)
  await published()
  assert.equal((await send(mount+'/',{headers:{cookie:oldSession}})).status,401)
  const newSession = await login('connect/notes')
  assert.equal((await send(mount+'/',{headers:{cookie:newSession+'; '+oldCookie}})).status,200)
  assert.equal(visits.at(-1).headers.cookie,undefined)
  assert.equal((await api('/apps/notes',{},'DELETE')).status,200)
  const native = {...payload, authMode:'app-native-only', keepPrefix:true, enabledChannels:{lan:true,mobile:true}}
  reply((req,res) => res.writeHead(req.url === mount+'/' ? 200 : 404, {'content-type':'text/html'}).end('<p>notes</p>'))
  const start = visits.length
  const mounted = await api('/apps/probe',{port,slug:'notes'})
  assert.equal(mounted.status,200)
  assert.equal((await mounted.json()).recommendedKeepPrefix,true)
  assert.deepEqual(visits.slice(start).map(item=>item.path),['/',mount+'/'])
  for (const item of visits.slice(start)) {
    assert.equal(item.method,'GET')
    assert.equal(item.headers.cookie,undefined)
    assert.equal(item.headers.authorization,undefined)
  }
  assert.equal((await api('/apps/probe',{port,slug:'absent'})).status,422)
  assert.equal((await api('/apps/adopt',payload)).status,422)
  assert.equal((await api('/apps/adopt',native)).status,201)
  assert.equal((await (await api('/apps',null,'GET')).json()).apps[0].status,'running')
  assert.equal(visits.at(-1).path,mount+'/')
  await published()
  reply((_req,res) => res.writeHead(401).end())
  assert.equal((await send(mount+'/')).status,401)
  assert.equal(visits.at(-1).path,mount+'/')
  upstream.closeAllConnections()
  await new Promise(resolve => upstream.close(resolve))
  assert.equal((await (await api('/apps',null,'GET')).json()).apps[0].status,'stopped')
  assert.equal((await api('/routes/notes/mobile-verify',{})).status,409)
  assert.equal(store.apps()[0].verification.mobileVerifiedAt,null)
})
