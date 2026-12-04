import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appMetrics, hardwareDashboard, plannedTemplates, views } from '../packages/ui/js/views.js'
import { appIcon, installedIconName } from '../packages/ui/js/icons.js'
import { storageCard } from '../packages/ui/js/components.js'

const app = {id:'demo',name:'示例 <网页>',status:'running',managementMode:'managed',templateId:'dsh',
  runtime:{bindHost:'127.0.0.1',port:3100},routing:{mountPath:'/openclaw/apps/demo',authMode:'dsh-token-exchange',
    stripPrefix:true,enabledChannels:{lan:true,mobile:false}},verification:{}}
const state = () => ({
  apps:[structuredClone(app)], config:{channels:{lan:{origin:'http://nas.local'},mobile:{origin:'http://127.0.0.1:5050'}}},
  browserOrigin:'http://nas.local', templates:[], checks:{}, doctor:{arch:'arm64'},
  telemetry:{cpu:{percent:0,cores:4,tempC:null},memory:{usedBytes:1e9,totalBytes:4e9,percent:25},
    gpu:{available:false,loadAvg1m:.36},apps:{demo:{cpuPercent:1.25,rssBytes:123e6}}},
  telemetryHistory:[0,20,0],storage:{volumes:[
    {kind:'system',totalBytes:20e9,freeBytes:8e9,usedBytes:11e9},
    {kind:'hdd',totalBytes:2e12,freeBytes:1.5e12,isDefault:true,writable:true},
  ]},
})

test('dashboard shows independent system and data disk gauges with their own capacities',()=>{
  const s=state()
  s.telemetry.gpu={available:true,name:'引擎 <1>',percent:15}
  const html=hardwareDashboard(s)
  assert.equal((html.match(/class="gauge-svg"/g)||[]).length,4)
  assert.match(html,/data-storage-metric="system"[^]*?55%[^]*?系统盘[^]*?8 GB 可用[^]*?共 20 GB[^]*?<\/button>/)
  assert.match(html,/data-storage-metric="hdd"[^]*?25%[^]*?机械硬盘数据盘[^]*?1.5 TB 可用[^]*?共 2 TB[^]*?<\/button>/)
  for (const expected of ['id="hardware-dashboard"','0%','25%','points=']) assert.ok(html.includes(expected),expected)
  assert.doesNotMatch(html,/°C|N\/A|MiB|NaN|GPU|图形引擎|系统负载|系统盘可用/)
  s.telemetry.cpu.tempC=48
  assert.match(hardwareDashboard(s),/48°C/)
  s.telemetry=null
  s.telemetryHistory=[]
  s.storage={volumes:[]}
  const missing=hardwareDashboard(s)
  assert.doesNotMatch(missing,/points=|0%|°C|NaN|TB 可用/)
  assert.match(missing,/未取得容量/)
  s.doctor.disk={totalBytes:40e9,freeBytes:30e9}
  s.storage.volumes=[{kind:'system',totalBytes:null,freeBytes:null}]
  assert.match(hardwareDashboard(s),/data-storage-metric="system"[^]*?25%[^]*?30 GB 可用[^]*?共 40 GB/)
})

test('homepage exposes only measured running managed process resources and accessible compact actions',()=>{
  const s=state()
  assert.equal(appMetrics('demo',s),'CPU 1.3% · 123 MB')
  let html=views.apps(s)
  assert.match(html,/data-app-metrics="demo"/)
  assert.match(html,/aria-label="手机打开"/)
  assert.match(html,/aria-label="运行与版本管理"/)
  assert.match(html,/示例 &lt;网页&gt;/)
  assert.doesNotMatch(html,/127\.0\.0\.1:3100|只读登记|dsh-token-exchange|已保留回退版/)
  s.apps[0].status='stopped'
  assert.equal(appMetrics('demo',s),'')
  s.apps[0].status='running'
  s.apps[0].managementMode='external-readonly'
  assert.equal(appMetrics('demo',s),'')
})

test('read-only switches stay disabled while light paths indicate enabled channels and active checks independently',()=>{
  const s=state()
  s.checking='demo'
  s.apps[0].managementMode='external-readonly'
  const html=views.routes(s)
  assert.equal((html.match(/data-channel="(?:lan|mobile)" disabled/g)||[]).length,2)
  assert.match(html,/class="beam-glow green pulse-check"/)
  assert.match(html,/class="beam-glow blue off"/)
  assert.doesNotMatch(html,/class="beam-glow blue pulse-check"/)
  assert.match(html,/一键检测通路|正在检测/)
  assert.doesNotMatch(html.replace(/<details\b[\s\S]*?<\/details>/g,''),/127\.0\.0\.1:3100|WebSocket/)
})

test('catalog previews all four projects without exposing an install action until a manifest is present',()=>{
  const s=state()
  let html=views.library(s)
  assert.deepEqual(plannedTemplates.map(t=>t.id),['filebrowser','memos','navidrome','photos'])
  assert.equal((html.match(/data-action="preview"/g)||[]).length,4)
  assert.doesNotMatch(html,/data-action="install"/)
  s.templates=[{id:'memos',name:'Memos',category:'notes',shortDesc:'本地笔记'}]
  s.category='notes'
  html=views.library(s)
  assert.match(html,/data-action="install" data-id="memos"/)
  assert.doesNotMatch(html,/data-action="preview"|Navidrome/)
  s.templates[0].compatible=false
  html=views.library(s)
  assert.match(html,/data-action="preview" data-id="memos"/)
  assert.doesNotMatch(html,/data-action="install"/)
})

test('sidebar distinguishes real volume capacities from undetected disks',()=>{
  const s=state()
  const disks=storageCard(null,s.storage)
  assert.match(disks,/1.5 TB/)
  assert.match(disks,/8 GB/)
  assert.equal((disks.match(/<progress/g)||[]).length,2)
  assert.match(storageCard(null,{volumes:[]}),/暂未识别/)
  assert.doesNotMatch(storageCard(null,{volumes:[]}),/<progress/)
  Object.assign(s.storage.volumes[1],{unavailable:true,writable:false,totalBytes:null,freeBytes:null})
  s.storage.defaultAvailable=false
  assert.match(storageCard(null,s.storage),/挂载无法读取/)
  assert.match(hardwareDashboard(s),/挂载无法读取/)
  assert.match(views.settings(s),/可暂停并恢复 OpenClaw/)
  assert.doesNotMatch(views.settings(s),/选择文件夹|允许访问 NAS 文件夹/)
})

test('DSH uses the official install icon while old custom AI registrations stay generic', () => {
  const mark = appIcon(installedIconName(app))
  assert.ok(mark.includes('src="./assets/deepseek-harness/icon-192.png"'))
  for (const icon of ['dsh','assistant']) {
    const custom = installedIconName({templateId:'custom', icon})
    assert.equal(custom,'assistant')
    assert.doesNotMatch(appIcon(custom),/deepseek-harness/)
  }
})
