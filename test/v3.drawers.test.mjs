import test from 'node:test'
import assert from 'node:assert/strict'
import { listTemplates } from '../packages/core/template-loader.mjs'
import { drawerContent } from '../packages/ui/js/drawers.js'
import { tasksView } from '../packages/ui/js/progress.js'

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

test('details show only local previews, real storage controls and supported installation choices',()=>{
  const s=state()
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
  s.drawer={type:'lifecycle',id:'mine'}
  const managed=drawerContent(s)
  assert.equal((managed.match(/<section class="manage-card/g)||[]).length,3)
  assert.match(managed,/CPU 12.3% · 内存 200 MB/)
  assert.match(managed,/data-purpose="app"/)
  assert.match(managed,/回到旧版/)
  assert.match(managed,/<details class="adv-accordion lifecycle-advanced"><summary>/)
})

test('radar follows confirmed task stages and only opens a running app on the current channel',()=>{
  const s=state()
  const task={id:'operation',operation:'install',appId:'mine',status:'running',stage:'download',stages:[
    {id:'preflight',status:'succeeded'},{id:'download',status:'running',detail:'正在校验'},{id:'start',status:'pending'},{id:'route',status:'pending'},
  ],logs:['local <line>']}
  s.tasks=[task]
  assert.match(tasksView(s),/aria-valuenow="25"/)
  assert.match(tasksView(s),/正在校验/)
  task.status='failed'; task.stages[1].status='failed'
  assert.match(tasksView(s),/class="failed"/)
  assert.match(tasksView(s),/data-action="retry"/)
  assert.match(tasksView(s),/local &lt;line&gt;/)
  assert.match(tasksView(s),/<details class="adv-accordion progress-log"><summary>/)
  task.status='succeeded'
  task.stages.forEach(step=>step.status='succeeded')
  assert.match(tasksView(s),/aria-valuenow="100"/)
  assert.match(tasksView(s),/href="http:\/\/127\.0\.0\.1:5050\/openclaw\/apps\/mine\/"/)
  s.apps[0].status='stopped'
  assert.doesNotMatch(tasksView(s),/立即打开应用/)
})

test('workspace migrations show real stages without an estimated byte percentage',()=>{
  const s=state()
  s.tasks=[{id:'move',operation:'migrate',appId:'mine',status:'running',stage:'copy',stages:[
    {id:'check',status:'succeeded'},{id:'copy',status:'running',detail:'正在复制文件'},
    {id:'restore',status:'pending'},{id:'confirm',status:'pending'},
  ]}]
  const view=tasksView(s)
  assert.match(view,/正在复制文件/)
  assert.match(view,/恢复运行状态/)
  assert.match(view,/确认目录/)
  assert.match(view,/<strong>1\/4<\/strong>/)
  assert.doesNotMatch(view,/<strong>\d+%<\/strong>|下载校验/)
})

test('a newly selected task waits for its own snapshot before showing progress',()=>{
  const s=state()
  s.drawer={type:'tasks',id:'new'}
  assert.match(tasksView(s),/正在读取任务进度/)
  s.tasks=[{id:'old',operation:'uninstall',appId:'mine',status:'succeeded'}]
  const loading=tasksView(s)
  assert.match(loading,/正在读取任务进度/)
  assert.doesNotMatch(loading,/卸载完成|100%|暂无操作记录/)

  s.drawer={type:'tasks'}
  assert.match(tasksView(s),/class="progress-focus done" id="task-old"/)
  s.tasks.push({id:'new',operation:'install',appId:'mine',status:'queued'})
  assert.match(tasksView(s),/class="progress-focus live" id="task-new"/)
  s.drawer.id='old'
  assert.match(tasksView(s),/class="progress-focus done" id="task-old"/)
  s.drawer.id='new'
  assert.match(tasksView(s),/class="progress-focus live" id="task-new"/)
})
