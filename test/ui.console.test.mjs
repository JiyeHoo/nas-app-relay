import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { views, pages } from '../packages/ui/js/views.js'
import { drawerContent } from '../packages/ui/js/drawers.js'
import { watchTask } from '../packages/ui/js/api.js'
import { newWizard, suggestedSlug, importChoices } from '../packages/ui/js/access-wizard.js'
import { taskSummary } from '../packages/ui/js/task-summary.js'
import { qrSvg } from '../packages/ui/js/qrcode.js'
import { appIcon, installedIconName, storeIconName } from '../packages/ui/js/icons.js'
import { storeMediaSrc, updateStoreMedia } from '../packages/ui/js/store-media.js'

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
  s.apps[0].templateId='another-app'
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
  assert.match(drawerContent(s),/>操作记录<\/h3>/)
  assert.match(drawerContent(s),/data-action="select-task" data-id="test-task"/)
  s.drawer.id='test-task'
  assert.match(drawerContent(s),/data-action="retry" data-id="test-task"/)
})

test('catalog filters separate planned apps, offline choices derive from the manifest', () => {
  const s=state()
  s.apps=[]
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

test('catalog refresh states and independently editable store settings render current data', () => {
  const s=state()
  s.apps=[]
  assert.match(views.library(s), /role="status">显示内置列表/)
  assert.match(views.library(s), /data-action="refresh-store"[^>]*>刷新商店/)
  s.storeRefreshing=true
  assert.match(views.library(s), /data-action="refresh-store"[^>]+disabled aria-busy="true"[^>]*><span class="store-spinner"/)
  s.storeRefreshing=false
  s.store={sourceStatus:'synced',fetchedAt:'2026-12-02T09:00:00Z'}
  assert.match(views.library(s), /role="status">已同步 · /)
  s.storeOffline=true
  assert.match(views.library(s), /离线模式 · 上次同步/)
  assert.match(views.library(s), /data-action="install" data-id="dsh"/)
  let settings=views.settings(s)
  assert.match(settings, /name="registryUrl" value="https:\/\/raw\.githubusercontent\.com\/JiyeHoo\/nas-app-store\/main\/index\.json"/)
  assert.match(settings, /data-action="reset-store-source"/)
  s.config.store={registryUrl:'https://example.github.io/store/index.json',githubMirrorPrefix:'https://mirror.example/'}
  settings=views.settings(s)
  assert.match(settings, /id="config-form"[\s\S]*<\/form><\/section>\s*<section class="settings-card" id="store-settings">/)
  assert.match(settings, /id="store-config-form"[\s\S]*name="registryUrl" value="https:\/\/example\.github\.io\/store\/index\.json"/)
  assert.match(settings, /name="githubMirrorPrefix" value="https:\/\/mirror\.example\/"/)
  assert.match(settings, /SHA-256/)
})

test('remote application uses standard install, upgrade and offline import controls', () => {
  const s=state()
  const pkg={type:'single-binary',arch:['arm64'],platform:['linux'],sha256:'1'.repeat(64)}
  s.templates=[{id:'filebrowser',name:'FileBrowser <文件管理>',source:'remote',compatible:true,category:'files',summary:'管理硬盘文件',
    icon:'<svg>',defaultVersion:'1.0.0',versions:[{version:'1.0.0',strategies:[{...pkg,arch:['x64']}]},
      {version:'1.1.0',strategies:[pkg]},{version:'1.2.0',strategies:[pkg]}],
    screenshots:[{title:'本地预览 <文件夹>',preset:'folders'},{title:'远程预览',src:'https://example.invalid/preview.webp'}],
    storage:{allowCustomNasMount:true,permissionsNote:'登录后可整理 <工作区> 文件。'}}]
  const catalog=views.library(s)
  assert.equal((catalog.match(/FileBrowser/g)||[]).length,1)
  assert.match(catalog, /data-action="install" data-id="filebrowser"/)
  assert.match(catalog, /class="app-emblem custom"/)
  s.apps[0].routing.slug='filebrowser'
  s.drawer={type:'install',id:'filebrowser'}
  const install=drawerContent(s)
  assert.match(install, /name="appId" value="filebrowser-2"/)
  assert.match(install, /FileBrowser &lt;文件管理&gt;/)
  assert.match(install, /value="1\.1\.0" selected/)
  assert.match(install, /本地预览 &lt;文件夹&gt;/)
  assert.match(install, /&lt;工作区&gt;/)
  assert.doesNotMatch(install, /example\.invalid|value="1\.0\.0"|运行命令/)
  s.drawer={type:'offline'}
  assert.match(drawerContent(s), /data-template-id="filebrowser"[^>]*data-strategy="single-binary"[^>]*>[^<]*ARM64 独立程序/)
  s.apps[0].templateId='filebrowser'
  s.apps[0].currentVersion='1.1.0'
  s.apps[0].storeUpdate={version:'1.2.0'}
  s.drawer={type:'lifecycle',id:'dsh'}
  assert.match(drawerContent(s), /可更新到 v1\.2\.0[\s\S]*data-action="store-upgrade" data-id="dsh"/)
})

test('the store offers an update without replacing Open and confirms a single version transition', () => {
  const s=state(), [managed]=s.apps
  managed.currentVersion='1.2.0'
  managed.storeUpdate={version:'1.3.0'}
  let catalog=views.library(s)
  assert.match(catalog, /有更新 · v1\.3\.0/)
  assert.match(catalog, /href="http:\/\/nas\.local:8080\/openclaw\/apps\/dsh\/"[^>]*>打开<\/a>/)
  assert.match(catalog, /data-action="store-upgrade" data-id="dsh"[^>]*>更新<\/button>/)
  assert.doesNotMatch(catalog, /data-action="install" data-id="dsh"/)
  s.drawer={type:'store-upgrade',id:managed.id}
  let confirmation=drawerContent(s)
  assert.match(confirmation, /当前版本[\s\S]*v1\.2\.0[\s\S]*目标版本[\s\S]*v1\.3\.0/)
  assert.match(confirmation, /短暂重启.*工作区和数据目录会保留/)
  assert.match(confirmation, /id="store-upgrade-form" data-id="dsh"[\s\S]*name="fromVersion" value="1\.2\.0"[\s\S]*name="version" value="1\.3\.0"/)
  managed.status='stopped'
  assert.match(drawerContent(s), /更新成功后会启动应用/)
  s.tasks=[{id:'busy',appId:managed.id,status:'queued',operation:'upgrade'}]
  catalog=views.library(s)
  confirmation=drawerContent(s)
  for (const html of [catalog,confirmation]) {
    assert.match(html, /正在更新[\s\S]*data-action="tasks" data-id="busy"[^>]*>查看进度/)
    assert.doesNotMatch(html, /data-action="store-upgrade"|id="store-upgrade-form"/)
  }
  s.tasks[0].status='cancelling'
  for (const html of [views.library(s),drawerContent(s)]) {
    assert.match(html, /正在取消[\s\S]*data-action="tasks" data-id="busy"[^>]*>查看进度/)
    assert.doesNotMatch(html, /data-action="store-upgrade"|id="store-upgrade-form"/)
  }
  s.tasks=[]
  managed.currentVersion='1.3.0'
  delete managed.storeUpdate
  assert.doesNotMatch(views.library(s), /有更新|data-action="store-upgrade"/)
  assert.doesNotMatch(drawerContent(s), /id="store-upgrade-form"/)
})

test('several updatable instances are selected separately in store details', () => {
  const s=state(), [first]=s.apps
  Object.assign(first,{currentVersion:'1.0.0',storeUpdate:{version:'1.3.0'}})
  const second=structuredClone(first)
  Object.assign(second,{id:'second',currentVersion:'1.1.0'})
  const linked=structuredClone(first)
  Object.assign(linked,{id:'old-setup',managementMode:'relay-only'})
  s.apps.push(second,linked)
  const catalog=views.library(s)
  assert.match(catalog, /data-action="preview" data-id="dsh"[^>]*>查看更新<\/button>/)
  assert.doesNotMatch(catalog, /data-action="store-upgrade"/)
  s.drawer={type:'preview',id:'dsh'}
  const detail=drawerContent(s)
  assert.match(detail, /v1\.0\.0 → v1\.3\.0[\s\S]*data-action="store-upgrade" data-id="dsh"/)
  assert.match(detail, /v1\.1\.0 → v1\.3\.0[\s\S]*data-action="store-upgrade" data-id="second"/)
  assert.doesNotMatch(detail, /data-action="store-upgrade" data-id="old-setup"/)
})

test('installed catalog entries open a running instance on the current channel and show other instances in details', () => {
  const s=state()
  const [stopped]=s.apps
  stopped.status='stopped'
  const lan=structuredClone(app)
  Object.assign(lan,{id:'dsh-lan',name:'电脑实例'})
  Object.assign(lan.routing,{mountPath:'/openclaw/apps/desktop',enabledChannels:{lan:true,mobile:false}})
  const mobile=structuredClone(app)
  Object.assign(mobile,{id:'dsh-mobile',name:'手机实例'})
  Object.assign(mobile.routing,{mountPath:'/openclaw/apps/on-phone',enabledChannels:{lan:false,mobile:true}})
  s.apps.push(lan,mobile)
  s.browserOrigin='http://127.0.0.1:5050'
  const store=views.library(s)
  assert.match(store, /data-action="preview" data-id="dsh"/)
  assert.match(store, /已安装/)
  assert.match(store, /href="http:\/\/127\.0\.0\.1:5050\/openclaw\/apps\/on-phone\/"[^>]*>打开<\/a>/)
  assert.doesNotMatch(store, />获取<|data-action="install"|http:\/\/nas\.local/)
  s.drawer={type:'preview',id:'dsh'}
  const detail=drawerContent(s)
  assert.match(detail, /手机实例[\s\S]*dsh-mobile[\s\S]*电脑实例[\s\S]*dsh-lan/)
  assert.match(detail, /data-action="manage-route" data-id="dsh-lan"/)
  assert.match(detail, /data-action="lifecycle" data-id="dsh"/)
  assert.match(detail, /href="http:\/\/127\.0\.0\.1:5050\/openclaw\/apps\/on-phone\/"[^>]*>打开<\/a>/)
  assert.doesNotMatch(detail, /id="install-form"|立即安装/)
  s.browserOrigin='http://nas.local:8080'
  assert.match(views.library(s), /href="http:\/\/nas\.local:8080\/openclaw\/apps\/desktop\/"/)
})

test('stopped and inaccessible catalog apps keep management actions for recognized installations and registrations', () => {
  const s=state()
  const [entry]=s.apps
  s.drawer={type:'install',id:'dsh'}
  entry.status='stopped'
  for (const html of [views.library(s),drawerContent(s)]) {
    assert.match(html, /已停止/)
    assert.match(html, /data-action="lifecycle" data-id="dsh"/)
    assert.doesNotMatch(html, /href=|>获取<|立即安装/)
  }
  entry.status='running'
  for (const path of ['@example.invalid/','//example.invalid/','/openclaw/apps/../dsh','/openclaw/apps/dsh?unexpected=1']) {
    entry.routing.mountPath=path
    assert.doesNotMatch(views.library(s), /href=/)
  }
  entry.templateId='custom'
  entry.managementMode='relay-only'
  entry.routing.mountPath='/openclaw/apps/dsh'
  assert.match(views.library(s), /已关联[\s\S]*href="http:\/\/nas\.local:8080\/openclaw\/apps\/dsh\/"/)
  entry.routing.enabledChannels.lan=false
  for (const html of [views.library(s),drawerContent(s)]) {
    assert.match(html, /data-action="manage-route" data-id="dsh"/)
    assert.match(html, /当前入口不可用/)
    assert.doesNotMatch(html, /href=|>获取<|立即安装/)
  }
  entry.templateId=undefined
  entry.managementMode='external-readonly'
  entry.routing.mountPath='/openclaw/dsh'
  s.browserOrigin=s.config.channels.mobile.origin
  assert.match(views.library(s), /href="http:\/\/127\.0\.0\.1:5050\/openclaw\/dsh\/"/)
  s.browserOrigin='http://unconfigured.invalid'
  assert.doesNotMatch(views.library(s), /href=/)
})

test('store images use app-scoped same-origin routes and keep the local assets for fallback', () => {
  const s=state()
  const icon='./api/v1/store-media/dsh/'+'a'.repeat(64)
  const shot='./api/v1/store-media/dsh/'+'b'.repeat(64)
  const second='./api/v1/store-media/dsh/'+'c'.repeat(64)
  const foreign=shot.replace('/dsh/','/another-app/')
  for (const invalid of [foreign, 'https://example.invalid/'+shot, shot+'?x=1', shot+'\n', shot.toUpperCase(), {src:shot}]) {
    assert.equal(storeMediaSrc(invalid,'dsh'),null)
  }
  assert.equal(storeMediaSrc(icon,'dsh'),icon)
  s.templates=[{...template,media:{icon,screenshots:[{title:'对话 <截图>',src:shot},
    {title:'工作目录',src:second},{title:'其他应用截图',src:foreign}]}}]
  for (const html of [views.library(s),views.apps(s),views.routes(s)]) {
    assert.ok(html.includes(`data-store-media="icon" src="${icon}"`))
    assert.ok(html.includes('./assets/deepseek-harness/icon-192.png'))
  }
  s.drawer={type:'install',id:'dsh'}
  const markup=drawerContent(s)
  assert.ok(markup.includes(`src="${shot}" alt="对话 &lt;截图&gt;"`))
  assert.match(markup, /<figcaption>对话 &lt;截图&gt;<\/figcaption>/)
  assert.match(markup, /store-screenshots scrollable" tabindex="0"/)
  assert.match(markup, /data-store-media-fallback hidden[\s\S]+AI 对话与任务执行/)
  assert.doesNotMatch(markup,/其他应用截图|\/store-media\/another-app\//)
  s.templates[0].media={icon:foreign,screenshots:[{title:'其他应用截图',src:foreign}]}
  assert.doesNotMatch(drawerContent(s), /data-store-media|其他应用截图/)
  assert.match(drawerContent(s), /AI 对话与任务执行/)
  assert.match(appIcon(installedIconName({templateId:'camera-viewer'})), /assets\/easynvr\/icon\.png/)
  const xray=appIcon(storeIconName({id:'xray-proxy',icon:'custom'}))
  assert.match(xray,/assets\/xray\/logo-light\.svg/)
  assert.match(xray,/assets\/xray\/logo-dark\.svg/)
})

test('broken store images reveal local artwork or the screenshot status', () => {
  const classes=new Set()
  const icon={dataset:{storeMedia:'icon'},classList:classes,remove(){ this.removed=true }}
  updateStoreMedia({type:'load',target:icon})
  assert.equal(classes.has('store-media-loaded'),true)
  updateStoreMedia({type:'error',target:icon})
  assert.equal(icon.removed,true)

  const local={hidden:true,hasAttribute:name=>name==='data-store-media-fallback'}
  const placeholder={hidden:true}
  const frame={hidden:false,nextElementSibling:local,querySelector:()=>placeholder}
  const shot={hidden:false,dataset:{storeMedia:'screenshot'},closest:()=>frame}
  updateStoreMedia({type:'error',target:shot})
  assert.equal(frame.hidden,true)
  assert.equal(local.hidden,false)
  frame.nextElementSibling=null
  updateStoreMedia({type:'error',target:shot})
  assert.equal(shot.hidden,true)
  assert.equal(placeholder.hidden,false)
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
