import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { views, pages } from '../packages/ui/js/views.js'
import { drawerContent } from '../packages/ui/js/drawers.js'
import { watchTask } from '../packages/ui/js/api.js'
import { newWizard, suggestedSlug, importChoices } from '../packages/ui/js/access-wizard.js'
import { taskSummary } from '../packages/ui/js/task-summary.js'
import { qrSvg } from '../packages/ui/js/qrcode.js'

const template = JSON.parse(readFileSync(new URL('../templates/dsh/manifest.json',import.meta.url)))
const app = {
  id:'dsh', name:'DSH <fixture>', templateId:'dsh', managementMode:'managed', status:'running',
  currentVersion:template.defaultVersion, previousVersions:[], runtime:{bindHost:'127.0.0.1',port:3089},
  routing:{mountPath:'/openclaw/apps/dsh',enabledChannels:{lan:true,mobile:true},authMode:'dsh-token-exchange',
    stripPrefix:true,websocketPaths:['/api/remote.mux']}, verification:{modelStatus:'unverified'},
}
function state() {
  return {browserOrigin:'http://nas.local:8080',apps:[structuredClone(app)],templates:[template],tasks:[],checks:{},logs:{},config:{channels:{
    lan:{origin:'http://nas.local:8080'},mobile:{origin:'http://127.0.0.1:5050'}}},doctor:{root:'/srv/nas-apps',arch:'arm64',platform:'linux'}}
}

test('app, routes and phone drawer distinguish enabled, historical verification, unavailable and readonly', () => {
  const s = state()
  const row = s.apps[0]
  assert.match(views.apps(s), /DSH &lt;fixture&gt;/)
  assert.doesNotMatch(views.apps(s), /DSH <fixture>|电脑可用|手机可用/)
  row.verification.mobileVerifiedAt = '2026-12-02T09:00:00Z'
  row.verification.lastRouteCheck = {steps:[{id:'lan',status:'pass'}]}
  assert.match(views.apps(s), /手机可用/)
  row.status='stopped'
  assert.doesNotMatch(views.apps(s), /手机可用|电脑可用/)
  s.drawer={type:'phone',id:'dsh'}
  assert.match(drawerContent(s), /data-action="verify"[^>]+disabled/)
  row.managementMode='external-readonly'
  assert.equal(views.routes(s).match(/data-channel="(?:lan|mobile)" disabled/g).length,2)
  row.routing.enabledChannels.mobile=false
  assert.doesNotMatch(drawerContent(s), /qr-svg|data-action="verify"/)
})

test('opening an app follows the exact browser origin, including a customized mobile relay port', () => {
  const s = state()
  const row = s.apps[0]
  s.config.channels.mobile.origin = 'http://127.0.0.1:5071'
  s.browserOrigin = s.config.channels.mobile.origin
  let html = views.apps(s)
  assert.ok(html.includes('href="http://127.0.0.1:5071/openclaw/apps/dsh/"'))
  assert.doesNotMatch(html, /href="http:\/\/nas\.local/)
  assert.doesNotMatch(html, /data-action="copy-(?:lan|mobile)"/)
  s.drawer={type:'lifecycle',id:'dsh'}
  assert.match(drawerContent(s), /data-action="copy-lan"/)
  assert.match(drawerContent(s), /data-action="copy-mobile"/)
  assert.match(html, /data-action="phone"/)
  s.browserOrigin = s.config.channels.lan.origin
  assert.ok(views.apps(s).includes('href="http://nas.local:8080/openclaw/apps/dsh/"'))
  row.managementMode = 'external-readonly'
  row.routing.mountPath = '/openclaw/dsh'
  s.browserOrigin = s.config.channels.mobile.origin
  assert.ok(views.apps(s).includes('href="http://127.0.0.1:5071/openclaw/dsh/"'))
})

test('disabled or unknown browser channel opens matching controls without falling back to a different network', () => {
  const s = state(), row = s.apps[0]
  for (const channel of ['lan','mobile']) {
    s.browserOrigin = s.config.channels[channel].origin
    row.routing.enabledChannels[channel] = false
    const html = views.apps(s)
    assert.doesNotMatch(html,/href=/)
    assert.ok(html.includes('data-action="enable-channel" data-id="dsh" data-channel="' + channel + '"'))
    assert.ok(views.routes(s).includes('id="channel-dsh-' + channel + '"'))
    row.routing.enabledChannels[channel] = true
  }
  row.managementMode = 'external-readonly'
  row.routing.enabledChannels.mobile = false
  assert.ok(views.apps(s).includes('data-action="manage-route" data-id="dsh" data-channel="mobile"'))
  s.browserOrigin = 'http://127.0.0.1:5999'
  assert.match(views.apps(s),/选择访问入口/)
  assert.doesNotMatch(views.apps(s),/href=/)
})

test('install drawer reserves a distinct instance ID, defaults to LAN, and lists the manifest versions', () => {
  const s=state()
  s.drawer={type:'install',id:'dsh'}
  const html = drawerContent(s)
  assert.match(html,/name="appId" value="dsh-2"/)
  assert.match(html,/name="lan" checked/)
  assert.match(html,/name="mobile">/)
  assert.ok(html.includes(template.versions[1].version))
  s.apps=[]
  assert.match(views.apps(s),/应用商店/)
  assert.match(drawerContent(s),/name="appId" value="dsh"/)
})

test('QR is generated offline and rejects credentials, URL parameters and non-web schemes', () => {
  const url='http://127.0.0.1:5050/openclaw/apps/dsh/'
  const svg = qrSvg(url)
  assert.match(svg, /shape-rendering="crispEdges"/)
  assert.ok(svg.includes('M4 4h1v1h-1z'))
  assert.doesNotMatch(svg, /<image|<script|token=/)
  for(const invalid of ['file:///tmp',url+'?token=x',url+'#secret','http://u:p@127.0.0.1:5050/']) assert.throws(()=>qrSvg(invalid))
})

test('SSE updates tasks and closes the stream once the server reports a terminal state', () => {
  let source
  const original = globalThis.EventSource
  class MockStream extends EventTarget {
    constructor() { super(); source = this }
    close() { this.closed=true }
    emit(type,status) { this.dispatchEvent(new MessageEvent(type, {data:JSON.stringify({id:'t',status})})) }
  }
  globalThis.EventSource=MockStream
  try {
    const updates=[]
    const stop=watchTask('t',task=>updates.push(task.status),assert.fail)
    source.emit('snapshot','running')
    source.emit('snapshot','succeeded')
    source.emit('done','succeeded')
    assert.deepEqual(updates,['running','succeeded'])
    assert.equal(source.closed,true)
    stop()
  } finally { globalThis.EventSource=original }
})

test('task watcher falls back to polling when EventSource is unavailable', async () => {
  const originalStream=globalThis.EventSource, originalFetch=globalThis.fetch
  globalThis.EventSource=undefined
  globalThis.fetch=async () => Response.json({id:'t',status:'failed'})
  let close
  try {
    const task=await new Promise((resolve,reject)=>{ close=watchTask('t',resolve,reject) })
    assert.equal(task.status,'failed')
  } finally { close?.(); globalThis.EventSource=originalStream; globalThis.fetch=originalFetch }
})

test('console navigation, application actions and promoted activity reflect the real state', () => {
  const s=state(), home=views.apps(s)
  assert.deepEqual(Object.keys(pages),['apps','library','routes','guide','settings'])
  const tile=home.match(/<article class="app-card">([\s\S]*?)<\/article>/)[1]
  assert.equal((tile.match(/<(button|a)\s/g)||[]).length,3)
  assert.doesNotMatch(tile,/只读登记|Origin|dsh-token-exchange|127\.0\.0\.1:3089|模型未验证/)
  assert.match(tile,/手机待测试/)
  assert.match(tile,/<svg /)
  assert.equal(taskSummary(s.tasks).text,'安装进度')
  s.tasks=[{id:'test-task',operation:'install',appId:'abc',status:'failed'}]
  assert.deepEqual(taskSummary(s.tasks),{text:'1 项失败',style:'failed'})
  s.tasks.push({id:'active',operation:'upgrade',appId:'def',status:'running'})
  assert.deepEqual(taskSummary(s.tasks),{text:'升级中…',style:'running'})
  s.drawer={type:'tasks'}
  assert.match(drawerContent(s),/操作进度与记录/)
  assert.match(drawerContent(s),/data-action="retry" data-id="test-task"/)
})

test('catalog filters separate planned apps, offline choices derive from the manifest', () => {
  const s=state()
  s.category='notes'
  let html=views.library(s)
  assert.match(html,/Memos/)
  assert.doesNotMatch(html,/FileBrowser|data-action="install"/)
  s.category='all'
  html=views.library(s)
  assert.match(html,/FileBrowser/)
  assert.match(html,/data-action="offline"/)
  assert.match(html,/data-action="install" data-id="dsh"/)
  s.drawer={type:'offline'}
  assert.equal(importChoices(s.templates).length,template.versions.reduce((n,v)=>n+v.strategies.length,0))
  assert.match(drawerContent(s),/name="sourcePath"/)
  assert.match(drawerContent(s),/ARM64 wheel/)
  const ordinarySettings=views.settings(s).replace(/<details\b[\s\S]*?<\/details>/g,'')
  assert.doesNotMatch(ordinarySettings,/Origin|省略端口时的 Host|dsh-token-exchange|MiB/)
  assert.match(views.guide(s),/guide-phone/)
  assert.match(views.guide(s),/guide-admin/)
})

test('custom wizard retains choices, escapes probe messages and previews both deployment origins', () => {
  const s=state(), w=newWizard(s.apps)
  assert.equal(suggestedSlug('DSH',s.apps),'dsh-2')
  assert.equal(suggestedSlug('家庭文件',[]),'my-app')
  s.drawer={type:'adopt',form:w}
  assert.match(drawerContent(s),/name="port" min="1024" max="65535"/)
  w.step=2
  w.probe={warnings:[{message:'检查 <base> 设置'}]}
  let html=drawerContent(s)
  assert.match(html,/&lt;base&gt;/)
  assert.match(html,/value="relay-gateway-session" checked/)
  w.step=3; w.slug='house-files'
  html=drawerContent(s)
  assert.match(html,/nas\.local:8080\/openclaw\/apps\/house-files\//)
  assert.match(html,/127\.0\.0\.1:5050\/openclaw\/apps\/house-files\//)
  assert.match(html,/name="lan" checked/)
  assert.doesNotMatch(html,/name="mobile" checked/)
})
