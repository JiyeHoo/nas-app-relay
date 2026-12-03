import test from 'node:test'
import assert from 'node:assert/strict'
import { listTemplates } from '../packages/core/template-loader.mjs'
import { drawerContent } from '../packages/ui/js/drawers.js'
import { tasksView } from '../packages/ui/js/progress.js'
import { taskSummary } from '../packages/ui/js/task-summary.js'

const template=listTemplates().find(t=>t.id==='dsh')
function state() {
  const app={id:'mine',templateId:'dsh',managementMode:'managed',name:'我的应用',status:'running',currentVersion:template.defaultVersion,
    runtime:{bindHost:'127.0.0.1',port:3089,workspaceDir:'/vol/data/mine',workspaceStorage:{volumeId:'fixture'}},
    routing:{authMode:'dsh-token-exchange',enabledChannels:{lan:true,mobile:true},mountPath:'/openclaw/apps/mine'},previousVersions:['0.1.0']}
  return {apps:[app],templates:[template],tasks:[],logs:{},browserOrigin:'http://127.0.0.1:5050',
    telemetry:{apps:{mine:{cpuPercent:12.3,rssBytes:200e6}}},doctor:{root:'/relay',arch:'arm64',platform:'linux'},
    config:{channels:{lan:{origin:'http://localhost:8080'},mobile:{origin:'http://127.0.0.1:5050'}}},
    storage:{defaultDataRoot:'/vol/data',defaultAvailable:true,volumes:[{id:'fixture',kind:'hdd',mountPoint:'/vol',isDefault:true}]}}
}

test('online download speed uses units that fit the measured transfer rate',()=>{
  const s=state()
  const task={id:'online',appId:'mine',operation:'upgrade',status:'running',stage:'download',
    stages:[{id:'download',status:'running'}],progress:{kind:'download',receivedBytes:1000,totalBytes:5000}}
  s.drawer={type:'tasks',id:task.id}
  s.tasks=[task]
  for (const [speed,expected] of [[0,'0 B/s'],[250,'250 B/s'],[14500,'14.5 KB/s'],[2250000,'2.25 MB/s']]) {
    task.progress.bytesPerSecond=speed
    assert.ok(tasksView(s).includes(`>${expected}</small>`))
  }
  task.progress.totalBytes=undefined
  assert.match(tasksView(s),/已下载 1 KB · 总大小未知[\s\S]*2\.25 MB\/s/)
  for (const speed of [-10,'1024',NaN,Infinity]) {
    task.progress.bytesPerSecond=speed
    assert.doesNotMatch(tasksView(s),/task-download-speed/)
  }
  task.progress={kind:'verify',bytesPerSecond:2250000}
  assert.doesNotMatch(tasksView(s),/task-download-speed/)
})

test('details show only local previews, real storage controls and supported installation choices',()=>{
  const s=state()
  const installed=s.apps
  s.apps=[]
  s.drawer={type:'install',id:'dsh'}
  const detail=drawerContent(s)
  assert.equal((detail.match(/class="shot-frame"/g)||[]).length,2)
  assert.doesNotMatch(detail,/<(?:img|image)[^>]+https?:/)
  assert.match(detail,/data-purpose="install"/)
  assert.match(detail,/name="dataRoot"/)
  assert.match(detail,/立即安装/)
  s.drawer={type:'preview',id:'photos'}
  const planned=drawerContent(s)
  assert.match(planned,/下期上架/)
  assert.equal((planned.match(/class="shot-frame"/g)||[]).length,2)
  assert.doesNotMatch(planned,/id="install-form"/)
  s.templates.push({...template,id:'incompatible',compatible:false,compatibilityReason:'当前启动器尚未适配'})
  s.drawer={type:'preview',id:'incompatible'}
  const unsupported=drawerContent(s)
  assert.match(unsupported,/当前启动器尚未适配/)
  assert.doesNotMatch(unsupported,/id="install-form"/)
  s.apps=installed
  s.drawer={type:'lifecycle',id:'mine'}
  const managed=drawerContent(s)
  assert.equal((managed.match(/<section class="manage-card/g)||[]).length,3)
  assert.match(managed,/CPU 12.3% · 内存 200 MB/)
  assert.match(managed,/data-purpose="app"/)
  assert.match(managed,/回到旧版/)
  assert.match(managed,/<details class="adv-accordion lifecycle-advanced"><summary>/)
})

test('live progress exposes the confirmed stage, while failed and successful results fold their details',()=>{
  const s=state()
  const task={id:'operation',operation:'install',appId:'mine',status:'running',stage:'download',stages:[
    {id:'preflight',status:'succeeded'},{id:'download',status:'running',detail:'正在校验'},{id:'start',status:'pending'},{id:'route',status:'pending'},
  ],logs:['local <line>']}
  s.tasks=[task]
  s.drawer={type:'tasks',id:task.id}
  let view=tasksView(s)
  assert.match(view,/aria-valuemax="4" aria-valuenow="1"/)
  assert.match(view.split('<details')[0],/正在校验/)
  assert.match(view,/<details class="adv-accordion task-details" data-task-details="operation" data-task-attempt="0"><summary>操作详情/)
  assert.doesNotMatch(view,/<details[^>]+\bopen\b/)
  task.status='failed'; task.stages[1].status='failed'
  task.attempts=2
  task.message='下载文件 <asset> 不完整\n详细失败原因'
  view=tasksView(s)
  const [summary, details]=view.split('<details')
  assert.match(summary,/安装失败/)
  assert.match(summary,/下载文件 &lt;asset&gt; 不完整/)
  assert.match(summary,/data-action="retry"/)
  assert.match(summary,/data-action="cancel-task"/)
  assert.doesNotMatch(summary,/详细失败原因|local|role="progressbar"/)
  assert.match(details,/class="failed"/)
  assert.match(details,/data-task-attempt="2"/)
  assert.match(details,/详细失败原因/)
  assert.match(details,/local &lt;line&gt;/)
  assert.doesNotMatch(view,/<details[^>]+\bopen\b/)
  task.status='succeeded'
  task.message=''
  task.stages.forEach(step=>step.status='succeeded')
  view=tasksView(s)
  assert.match(view,/安装完成/)
  assert.match(view,/href="http:\/\/127\.0\.0\.1:5050\/openclaw\/apps\/mine\/"/)
  assert.doesNotMatch(view,/role="progressbar"|<details[^>]+\bopen\b/)
  s.apps[0].routing.enabledChannels.mobile=false
  assert.match(tasksView(s),/data-action="manage-route"/)
  assert.doesNotMatch(tasksView(s),/立即打开应用/)
  s.apps[0].status='stopped'
  assert.match(tasksView(s),/data-action="lifecycle"/)
  assert.doesNotMatch(tasksView(s),/立即打开应用/)
})

test('download progress reports counted bytes and only shows a percentage when the total is known',()=>{
  const s=state()
  const task={id:'download',appId:'mine',operation:'upgrade',status:'running',stage:'download',cancellable:true,
    stages:[{id:'preflight',status:'succeeded'},{id:'download',status:'running',detail:'正在校验旧的阶段文字'}],
    progress:{kind:'download',receivedBytes:2500000,totalBytes:10000000}}
  s.tasks=[task]
  s.drawer={type:'tasks',id:task.id}
  let view=tasksView(s)
  assert.match(view,/正在下载安装包[\s\S]*已结束 <strong>1\/4<\/strong> 阶段/)
  assert.match(view,/2\.5 MB \/ 10 MB[\s\S]*<strong>25%<\/strong>/)
  assert.match(view,/aria-label="下载进度" aria-valuemin="0" aria-valuemax="10000000" aria-valuenow="2500000"/)
  assert.match(view,/data-action="cancel-task" data-id="download"[^>]*>取消任务/)
  assert.doesNotMatch(view.split('<details')[0],/正在校验旧的阶段文字|indeterminate/)
  task.progress={kind:'download',receivedBytes:480,totalBytes:null}
  view=tasksView(s)
  assert.match(view,/已下载 480 B · 总大小未知/)
  assert.match(view,/class="task-track indeterminate" role="progressbar" aria-label="下载进度"/)
  assert.doesNotMatch(view,/aria-valuenow|<strong>\d+%<\/strong>/)
  for (const [receivedBytes,totalBytes] of [[1000,999],[10,'100'],[-1,0],[NaN,100],[0,Infinity]]) {
    task.progress={kind:'download',receivedBytes,totalBytes}
    view=tasksView(s)
    assert.match(view,/class="task-track indeterminate"/)
    assert.doesNotMatch(view,/aria-valuenow|<strong>\d+%<\/strong>/)
  }
  task.progress={kind:'download',receivedBytes:9999999,totalBytes:10000000}
  assert.match(tasksView(s),/<strong>99%<\/strong>/)
  task.progress.receivedBytes=10000000
  assert.match(tasksView(s),/<strong>100%<\/strong>/)
  for (const [kind,title] of [['verify','正在校验安装包'],['prepare','正在准备安装文件']]) {
    task.progress={kind,receivedBytes:10000000,totalBytes:10000000}
    view=tasksView(s)
    assert.ok(view.includes(title))
    assert.match(view,/aria-label="已结束阶段" aria-valuemin="0" aria-valuemax="4" aria-valuenow="1"/)
    assert.doesNotMatch(view,/aria-label="下载进度"|<strong>100%<\/strong>/)
  }
  task.stage='start'; task.stages[1].status='succeeded'; task.stages.push({id:'start',status:'running'})
  task.cancellable=false
  view=tasksView(s)
  assert.match(view,/启动应用/)
  assert.doesNotMatch(view,/正在准备安装文件|data-action="cancel-task"/)
})

test('cancelling stops new actions and the cancelled update shows the retained application',()=>{
  const s=state()
  const task={id:'original',appId:'mine',operation:'upgrade',status:'cancelling',cancellable:true,
    stage:'download',progress:{kind:'download',receivedBytes:1000,totalBytes:2000}}
  s.tasks=[task]
  s.drawer={type:'tasks',id:task.id}
  let view=tasksView(s)
  assert.deepEqual(taskSummary(s.tasks),{text:'正在取消',style:'running'})
  assert.match(view,/正在取消升级[\s\S]*正在停止操作并清理临时文件/)
  assert.doesNotMatch(view,/data-action="(?:cancel-task|retry)"|role="progressbar"|立即打开应用/)
  task.status='cancelled'
  view=tasksView(s)
  assert.match(view,/升级已取消[\s\S]*我的应用 · 当前版本 v/)
  assert.match(view,/立即打开应用/)
  assert.doesNotMatch(view,/role="progressbar"|<details[^>]+\bopen\b/)
  s.apps=[]
  assert.match(tasksView(s),/返回我的应用/)
})

test('workspace migrations show real stages without an estimated byte percentage',()=>{
  const s=state()
  s.tasks=[{id:'move',operation:'migrate',appId:'mine',status:'running',stage:'copy',stages:[
    {id:'check',status:'succeeded'},{id:'copy',status:'running',detail:'正在复制文件'},
    {id:'restore',status:'pending'},{id:'confirm',status:'pending'},
  ]}]
  s.drawer={type:'tasks',id:'move'}
  const view=tasksView(s)
  assert.match(view,/正在复制文件/)
  assert.match(view,/恢复运行状态/)
  assert.match(view,/确认目录/)
  assert.match(view,/<strong>1\/4<\/strong>/)
  assert.doesNotMatch(view,/<strong>\d+%<\/strong>|下载校验/)
})

test('dedicated task history lists all operations and the selected task renders on its own',()=>{
  const s=state()
  s.tasks=[
    {id:'active',operation:'upgrade',appId:'mine',status:'running'},
    {id:'failed',operation:'migrate',appId:'mine',status:'failed',message:'目标盘不可用'},
    {id:'removed',operation:'uninstall',appId:'old',status:'succeeded'},
  ]
  s.drawer={type:'tasks'}
  let view=drawerContent(s)
  assert.match(view,/>操作记录<\/h3>/)
  assert.match(view,/data-action="select-task" data-id="active"/)
  assert.match(view,/data-action="select-task" data-id="failed"/)
  assert.match(view,/data-action="select-task" data-id="removed"/)
  assert.doesNotMatch(view,/正在升级|目标盘不可用|data-action="retry"|操作详情/)
  s.drawer={type:'tasks',id:'failed',fromHistory:true}
  view=drawerContent(s)
  assert.match(view,/>操作进度<\/h3>/)
  assert.match(view,/目标盘不可用/)
  assert.match(view,/data-action="retry" data-id="failed"/)
  assert.match(view,/data-action="task-history"[^>]*>返回操作记录/)
  assert.doesNotMatch(view,/class="task-history"|正在升级|data-action="select-task"/)
  s.drawer={type:'tasks',id:'removed'}
  view=drawerContent(s)
  assert.match(view,/卸载完成/)
  assert.match(view,/data-nav="apps"/)
  assert.doesNotMatch(view,/立即打开应用|取消任务|返回操作记录|data-action="select-task"/)
})

test('a newly selected task waits for its own snapshot before showing progress',()=>{
  const s=state()
  s.drawer={type:'tasks',id:'new'}
  assert.match(tasksView(s),/正在读取任务进度/)
  s.tasks=[{id:'old',operation:'uninstall',appId:'mine',status:'succeeded'}]
  const loading=tasksView(s)
  assert.match(loading,/正在读取任务进度/)
  assert.doesNotMatch(loading,/卸载完成|100%|暂无操作记录/)

  s.tasks.push({id:'new',operation:'install',appId:'mine',status:'queued'})
  const active=tasksView(s)
  assert.match(active,/class="progress-focus live" id="task-new"/)
  assert.doesNotMatch(active,/task-old|卸载完成|data-action="select-task"/)
  s.drawer.id='old'
  assert.match(tasksView(s),/class="progress-focus done" id="task-old"/)
  s.drawer.id='new'
  assert.match(tasksView(s),/class="progress-focus live" id="task-new"/)
})
