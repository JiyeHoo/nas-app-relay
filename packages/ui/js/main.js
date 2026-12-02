import { activeRevision, api, finished, loginUrl, watchTask } from './api.js'
import { address, btn, channelForOrigin, esc, icon, storageCard } from './components.js'
import { drawerContent, drawerPerf } from './drawers.js'
import { appMetrics, hardwareDashboard, pages, views } from './views.js'
import { directoryPicker } from './storage-settings.js'
import { existingService, installMethod, newWizard, strategyFits, suggestedSlug } from './access-wizard.js'
import { taskSummary } from './task-summary.js'

const $ = id => document.getElementById(id)
const state = {
  browserOrigin: location.origin,
  page: Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : 'apps',
  apps: [], templates: [], tasks: [], routes: null, doctor: null, config: null,
  storage:null, telemetry:null, telemetryHistory:[], checking:null, preference:'system',
  category:'all', drawer: null, detection: null, checks: Object.create(null), logs: Object.create(null), change:null,
}
const watchers = new Map()
let returnFocus, refreshSequence = 0, waiting = false, preference = 'system'
try { preference = localStorage.getItem('nas-relay-theme') || 'system' } catch {}
const systemTheme = matchMedia('(prefers-color-scheme: dark)')
function applyTheme() {
  state.preference=preference
  document.documentElement.dataset.theme = preference === 'system' ? (systemTheme.matches ? 'dark' : 'light') : preference
}
applyTheme()
systemTheme.addEventListener('change', applyTheme)

function toast(message) {
  const el = document.createElement('div')
  el.className = 'toast'
  el.textContent = message
  $('toast').append(el)
  setTimeout(() => el.remove(), 5500)
}
function showTaskTrigger() {
  const {text,style} = taskSummary(state.tasks)
  const trigger = $('task-trigger')
  trigger.classList.toggle('running',style==='running')
  trigger.classList.toggle('failed',style==='failed')
  trigger.setAttribute('aria-label',style?'安装进度，'+text:'安装进度与操作记录')
  $('task-label').textContent = text
}
function showNav() {
  const build = (page, mobile = false) => {
    const current = state.page === page
    const names = { apps:'应用',library:'商店',routes:'访问',settings:'设置' }
    return `<button type="button" class="${mobile?'mobile-tab':'nav-item'} ${current?'active':''}" data-nav="${page}" ${current?'aria-current="page"':''}>${icon(page)}<span>${mobile?names[page]:pages[page][2]}</span>${!mobile&&page==='apps'?'<span class="nav-badge">'+state.apps.length+'</span>':''}</button>`
  }
  $('desktop-nav').innerHTML = ['apps','library','routes'].map(p=>build(p)).join('')
  $('system-nav').innerHTML = ['guide','settings'].map(p=>build(p)).join('')
  $('mobile-nav').innerHTML = ['apps','library','routes','settings'].map(p=>build(p,true)).join('')
  $('page-title').textContent = pages[state.page][0]
  if ($('page-sub')) $('page-sub').textContent = pages[state.page][1]
  document.title = pages[state.page][0] + ' · 迅雷 NAS 应用中心'
  if (state.doctor) {
    const problem = state.doctor.checks?.some(check=>check.status==='fail')
    $('device').innerHTML = '<i class="pulse-dot"></i>' + (problem?'设备需要检查':'NAS 已连接')
    $('storage-card').innerHTML = storageCard(state.doctor.disk,state.storage)
  }
  showTaskTrigger()
}
function render() {
  showNav()
  if (!state.config) return
  $('view').innerHTML = views[state.page](state)
}
function draw() {
  const el = $('drawer'), backdrop = document.querySelector('.drawer-backdrop')
  const open = !!state.drawer
  for (const panel of document.querySelectorAll('.sidebar,.main-col')) panel.inert = open
  el.inert = !open
  el.setAttribute('aria-hidden', String(!open))
  backdrop.hidden = !open
  backdrop.classList.toggle('open', open)
  if (open) {
    el.dataset.type=state.drawer.type
    el.innerHTML = state.drawer.type==='directory' ? directoryPicker(state) : drawerContent(state)
    if (state.drawer.type === 'install') updateInstall(true)
  }
  el.classList.toggle('open',open)
}
function closeDrawer() {
  if (!state.drawer) return
  state.drawer = null
  draw()
  if (returnFocus?.isConnected) returnFocus.focus()
  else $('page-title').focus()
}
function openDrawer(type,id) {
  if (!state.drawer) returnFocus = document.activeElement
  state.drawer = type==='adopt' ? {type,id,form:newWizard(state.apps)} : {type,id}
  draw()
  $('drawer').querySelector('button')?.focus()
}
function navigate(page, section) {
  if (!Object.hasOwn(pages,page)) return
  closeDrawer()
  state.page = page
  state.change = null
  if (location.hash !== '#' + page) history.pushState(null,'','#' + page)
  render()
  if (section) {
    const target=$(section)
    if (target?.tagName==='DETAILS') target.open=true
    target?.scrollIntoView({block:'center'})
  }
  else $('workspace').scrollTop = 0
  if (page==='apps') void sampleTelemetry()
}
window.addEventListener('popstate',() => navigate(Object.hasOwn(pages,location.hash.slice(1)) ? location.hash.slice(1) : 'apps'))
function updateTaskDrawer() {
  const body = $('drawer').querySelector('.drawer-body')
  const scroll = body?.scrollTop || 0
  const expanded = Array.from(body?.querySelectorAll('details[open]') || [], node => node.closest('[id]')?.id)
  draw()
  const updated = $('drawer').querySelector('.drawer-body')
  for (const id of expanded) {
    const row = id && document.getElementById(id)
    const details = row?.querySelector('details')
    if (details) details.open = true
  }
  if (updated) updated.scrollTop=scroll
}
function observeTasks() {
  for (const task of state.tasks) {
    if (finished(task) || watchers.has(task.id)) continue
    watchers.set(task.id, watchTask(task.id, next => {
      const existing = state.tasks.findIndex(t=>t.id === next.id)
      if (existing >= 0) state.tasks[existing] = next
      showTaskTrigger()
      if (state.drawer?.type==='tasks') updateTaskDrawer()
      if (finished(next)) {
        watchers.delete(next.id)
        refresh().catch(error=>toast(error.message))
      }
    }, error => toast(error.message)))
  }
}
async function refresh(withDoctor = false) {
  const sequence = ++refreshSequence
  const [apps,templates,tasks,routes,config,doctor,active,storage] = await Promise.all([
    api('apps'), api('templates'), api('tasks'), api('routes'), api('system/config'),
    withDoctor || !state.doctor ? api('system/doctor') : state.doctor, activeRevision(), retrieveStorage(),
  ])
  if (sequence !== refreshSequence) return
  Object.assign(state,{apps:apps.apps,templates:templates.templates,tasks:tasks.tasks,routes,config,doctor,active,storage})
  diskSampleAt=Date.now()
  // Do not replace a user's settings form while unrelated tasks finish.
  if (state.page !== 'settings' || !document.querySelector('#config-form :focus')) render()
  else showNav()
  if (state.drawer?.type==='tasks') updateTaskDrawer()
  observeTasks()
  if (state.page==='apps') void sampleTelemetry()
}
// Refresh live service state even when changes originate in the CLI or supervisor.
// Keep open forms, expanded diagnostics and keyboard focus intact.
let polling = false
setInterval(async () => {
  if (polling || waiting || document.hidden || !state.config) return
  polling = true
  const sequence = refreshSequence
  try {
    const [apps, routes, tasks, active] = await Promise.all([api('apps'),api('routes'),api('tasks'),activeRevision()])
    if (sequence!==refreshSequence || waiting) return
    const changed=JSON.stringify(state.apps)!==JSON.stringify(apps.apps) || routes.revision!==state.routes.revision || active!==state.active
    const changedTasks=JSON.stringify(state.tasks)!==JSON.stringify(tasks.tasks)
    Object.assign(state,{apps:apps.apps,routes,tasks:tasks.tasks,active})
    if ((changed || !$('device').querySelector('i')) && state.page==='apps' && !state.drawer) render()
    else showTaskTrigger()
    if (changedTasks && state.drawer?.type==='tasks') updateTaskDrawer()
    observeTasks()
  } catch {
    $('device').textContent = '暂时无法连接设备'
  } finally { polling = false }
}, 10000)

let measuring=false, measuredAt=0, diskSampleAt=0, storageRead
function readWithDeadline(path,ms) {
  const controller=new AbortController()
  const timer=setTimeout(()=>controller.abort(),ms)
  return api(path,'GET',undefined,controller.signal).finally(()=>clearTimeout(timer))
}
function retrieveStorage() {
  if (!storageRead) {
    storageRead=readWithDeadline('system/storage',9000)
      .catch(()=>({...state.storage,stale:true,defaultAvailable:false}))
      .finally(()=>{storageRead=null})
  }
  return storageRead
}
async function refreshCapacity() {
  if (document.hidden || !state.config || !['apps','settings'].includes(state.page) || Date.now()-diskSampleAt<30000) return
  diskSampleAt=Date.now()
  const version=refreshSequence
  const disk=await retrieveStorage()
  if (version!==refreshSequence) return
  state.storage=disk
  if (state.doctor && $('storage-card')) $('storage-card').innerHTML=storageCard(state.doctor.disk,disk)
}
async function sampleTelemetry() {
  if (measuring || document.hidden || state.page!=='apps' || !state.config || Date.now()-measuredAt<1800) return
  measuring=true
  measuredAt=Date.now()
  try {
    const data=await readWithDeadline('system/telemetry',5000)
    if (document.hidden || state.page!=='apps') return
    state.telemetry=data
    const usage=data.cpu?.percent
    state.telemetryHistory=Number.isFinite(usage)?state.telemetryHistory.concat(usage).slice(-24):[]
  } catch {
    state.telemetry=null
    state.telemetryHistory=[]
  } finally { measuring=false }
  if (state.page!=='apps' || document.hidden) return
  const panel=$('hardware-dashboard')
  if (panel) {
    const focused=panel.contains(document.activeElement) ? document.activeElement?.dataset.nav : null
    panel.outerHTML=hardwareDashboard(state)
    if (focused==='settings') $('hardware-dashboard')?.querySelector('[data-nav=settings]')?.focus({preventScroll:true})
  }
  for (const node of document.querySelectorAll('[data-drawer-perf]')) node.innerHTML=drawerPerf(state,node.dataset.id)
  for (const node of document.querySelectorAll('[data-app-metrics]')) node.innerHTML=appMetrics(node.dataset.appMetrics,state)
}
setInterval(sampleTelemetry,2500)
setInterval(refreshCapacity,10000)
document.addEventListener('visibilitychange',()=>{ if (!document.hidden) void sampleTelemetry() })

async function listDirectory(path) {
  const picker=state.drawer
  if (picker?.type!=='directory') return
  picker.error=''
  try {
    const next=path?await api('system/storage/browse?path='+encodeURIComponent(path)):null
    if (state.drawer!==picker) return
    picker.list=next
  } catch (error) {
    if (state.drawer!==picker) return
    picker.error=error.message
  }
  draw()
  $('drawer-title')?.scrollIntoView({block:'nearest'})
}
async function startPicker(button) {
  const previous=state.drawer
  const purpose=button.dataset.purpose
  if (!['app','default','install'].includes(purpose)) return
  if (!previous) returnFocus=document.activeElement
  const previousContent=document.createDocumentFragment()
  if (previous) while ($('drawer').firstChild) previousContent.append($('drawer').firstChild)
  state.drawer={type:'directory',purpose,id:button.dataset.id,previous,previousContent,trigger:button,list:null}
  draw()
  $('drawer').querySelector('button')?.focus()
  await listDirectory(button.dataset.path||'')
}
function endPicker(path) {
  const picker=state.drawer
  if (picker?.type!=='directory') return
  if (!picker.previous) {closeDrawer();return}
  state.drawer=picker.previous
  $('drawer').dataset.type=state.drawer.type
  $('drawer').replaceChildren(picker.previousContent)
  if (path && picker.purpose==='install') {
    const form=$('install-form')
    if (form?.elements.dataRoot) {
      const field=form.elements.dataRoot
      if (field.tagName==='SELECT' && !Array.from(field.options).some(o=>o.value===path)) field.add(new Option(path,path))
      field.value=path
      if (form.elements.workspaceDir) form.elements.workspaceDir.value=''
      updateInstall()
      field.dispatchEvent(new Event('change',{bubbles:true}))
      const readout=form.querySelector('[data-storage-selection]')
      if (readout) readout.textContent=path
    }
  }
  picker.trigger?.focus()
}
async function useDirectory() {
  const picker=state.drawer
  if (picker?.type!=='directory' || !picker.list) return
  const path=picker.list.path
  if (picker.purpose==='install') {endPicker(path);return}
  if (picker.purpose==='app' && !confirm('切换此应用的数据目录？新目录会复制当前工作文件，切回已有位置会使用那里保留的文件。复制时会暂停运行中的应用，完成后恢复运行。')) return
  try {
    if (picker.purpose==='app') {
      const task=await api(appPath(picker.id,'storage'),'PATCH',{dataRoot:path,confirmRestart:true,background:true})
      if (state.drawer===picker) {endPicker();await followTask(task)}
      else await refresh()
      return
    }
    await api('system/storage','PATCH',{defaultDataRoot:path})
    if (state.drawer===picker) endPicker()
    await refresh()
    toast('默认数据目录已更新')
  } catch (error) {
    if (state.drawer!==picker) throw error
    picker.error=error.message; draw()
  }
}

async function detect() {
  const drawer=state.drawer
  state.detection=null
  try { state.detection=await api('apps/detect','POST') }
  catch(error) { state.detection={error:error.message} }
  const banner=$('existing-dsh')
  if (drawer===state.drawer && drawer?.form.step===1 && banner) banner.innerHTML=existingService(state)
}
function updateInstall(strategies = false) {
  const form = $('install-form')
  if (!form) return
  const {appId,version,strategy} = form.elements
  const t=state.templates.find(item=>item.id===form.dataset.template)
  if (strategies) {
    const choices = t.versions.find(v=>v.version === version.value)?.strategies || []
    const available = choices.filter(s => strategyFits(s,state.doctor))
    const methods = [...new Set(available.map(s=>s.type))].map(type=>{
      const variants=available.filter(s=>s.type===type)
      return variants.length===1 ? variants[0] : {type}
    })
    strategy.innerHTML = '<option value="auto">自动选择</option>' + methods.map(s=>`<option value="${esc(s.type)}">${esc(installMethod(s))}</option>`).join('')
  }
  const directory = form.dataset.root + '/apps/' + appId.value + '/'
  if ($('install-dirs')) $('install-dirs').textContent = directory + 'home'
  if ($('install-preview')) $('install-preview').textContent = '/openclaw/apps/' + appId.value + '/'
  const direct=form.elements.workspaceDir?.value?.trim()
  const base=form.elements.dataRoot?.value?.trim() || state.storage?.defaultDataRoot
  const location=direct || base
  const volume=state.storage?.volumes?.filter(v=>location && (location===v.browseRoot || location.startsWith(v.browseRoot+'/'))).sort((a,b)=>b.browseRoot.length-a.browseRoot.length)[0]
  const preview=form.querySelector('[data-storage-preview]')
  const storageKind=form.querySelector('[data-storage-kind]')
  const appFolder=(t.defaultDataSubdir || t.id)+(appId.value===t.id?'':'-'+appId.value)
  const missing=!direct && (!volume || state.storage?.stale || !volume.writable || (base===state.storage?.defaultDataRoot && state.storage?.defaultAvailable===false))
  if (preview) preview.textContent=direct || (missing?(base || '暂未读到数据目录'):volume.kind==='hdd'?base+'/'+appFolder:directory+'workspace')
  if (storageKind) storageKind.textContent=missing?'等待数据盘':volume?.kind==='hdd'?'迅雷 NAS 数据盘':direct?'已有工作区':'系统盘'
  const warning=form.querySelector('[data-storage-warning]')
  if (warning) {
    warning.textContent=missing?'所选数据目录暂时不可用，请检查挂载或选择其他位置。':volume?.kind==='system' && Number.isFinite(volume.freeBytes) && volume.freeBytes<2e9?'系统盘剩余不足 2 GB，建议选择机械硬盘。':''
    warning.hidden=!warning.textContent
  }
  const submit=document.querySelector('[type=submit][form=install-form]')
  if (submit) submit.disabled=missing || form.dataset.incompatible==='true'
}
async function copy(value) {
  try { await navigator.clipboard.writeText(value) }
  catch {
    const input = document.createElement('textarea')
    input.value = value
    ;(state.drawer ? $('drawer') : $('view')).append(input)
    input.select()
    const copied = document.execCommand('copy')
    input.remove()
    if (!copied) { window.prompt('复制此访问地址',value); return }
  }
  toast('已复制访问地址')
}
function saveWizard(form) {
  const values=new FormData(form), w=state.drawer.form
  if (w.step===1) {
    for (const key of ['name','port','slug','icon']) w[key]=String(values.get(key)||'').trim()
  } else if (w.step===2) {
    w.authMode=values.get('authMode')
    w.keepPrefix=values.has('keepPrefix')
    w.websocketPaths=String(values.get('websocketPaths')||'')
  } else {
    w.lan=values.has('lan'); w.mobile=values.has('mobile')
  }
  return w
}
async function advanceWizard(form) {
  const drawer=state.drawer, w=saveWizard(form)
  if (w.step===1) {
    if (!w.name) throw new Error('请填写应用名称')
    if (state.apps.some(a=>a.id===w.slug || a.routing?.slug===w.slug)) throw new Error('这个网址短名已被使用，请更换')
    w.probe=await api('apps/probe','POST',{port:Number(w.port),slug:w.slug})
    if (w.probe.recommendedKeepPrefix) w.keepPrefix=true
  } else if (w.step===3) {
    await api('apps/adopt','POST',{mode:'custom',name:w.name,slug:w.slug,icon:w.icon,port:Number(w.port),
      authMode:w.authMode,keepPrefix:w.keepPrefix,websocketPaths:w.websocketPaths.split(/\r?\n/).map(p=>p.trim()).filter(Boolean),
      enabledChannels:{lan:w.lan,mobile:w.mobile}})
    await refresh()
    if (state.drawer===drawer) navigate('apps')
    toast('应用已接入，可以从首页打开')
    return
  }
  if (state.drawer!==drawer) return
  w.step++; draw()
  $('drawer').querySelector('.drawer-body').scrollTop=0
  $('access-form').querySelector('input')?.focus({preventScroll:true})
}
function appPath(id, action='') { return 'apps/' + encodeURIComponent(id) + (action ? '/' + action : '') }
function routePath(id, action='') { return 'routes/' + encodeURIComponent(id) + (action ? '/' + action : '') }
async function followTask(response) {
  openDrawer('tasks',response.taskId)
  await refresh()
  $('task-'+response.taskId)?.scrollIntoView({block:'nearest'})
}
async function act(button) {
  const {action, id, channel, version} = button.dataset
  const app = state.apps.find(a=>a.id===id)
  switch(action) {
    case 'close': closeDrawer(); return
    case 'theme':
      if (['light','dark','system'].includes(id)) {
        preference=id; try { localStorage.setItem('nas-relay-theme',id) } catch {}
        applyTheme()
        const group=button.closest('[role=group]')
        for (const node of group?.querySelectorAll('[data-action=theme]') || []) node.setAttribute('aria-pressed',String(node.dataset.id===id))
      }
      return
    case 'browse-storage': await startPicker(button); return
    case 'storage-open': await listDirectory(button.dataset.path||''); return
    case 'storage-back': endPicker(); return
    case 'storage-choose': await useDirectory(); return
    case 'tasks': case 'offline': openDrawer(action); return
    case 'filter-category': state.category=id; render(); return
    case 'wizard-back': {
      const form=$('access-form')
      if (form) saveWizard(form)
      state.drawer.form.step--
      draw()
      $('drawer-title').scrollIntoView({block:'nearest'})
      return
    }
    case 'library': navigate('library'); return
    case 'refresh': await refresh(true); return
    case 'adopt': state.detection = null; openDrawer('adopt'); void detect(); return
    case 'detect': await detect(); return
    case 'phone': case 'install': case 'preview': case 'lifecycle': openDrawer(action,id); return
    case 'manage-route': {
      const section = channel ? 'channel-' + id + '-' + channel : 'route-' + id
      navigate('routes',section)
      if (channel) $(section)?.focus({preventScroll:true})
      return
    }
    case 'enable-channel':
      navigate('routes','channel-' + id + '-' + channel)
      state.change = {id,channel,on:true}
      render()
      $('route-' + id).querySelector('[data-action=confirm-channel]')?.focus()
      return
    case 'copy-lan': case 'copy-mobile': await copy(address(app,state.config,action.slice(5))); return
    case 'check':
      state.checking=id; render()
      try { state.checks[id] = await api(routePath(id,'check'),'POST'); await refresh() }
      finally { state.checking=null; if (state.page==='routes') render() }
      return
    case 'toggle':
      state.change = {id,channel,on:!app.routing.enabledChannels[channel]}
      render()
      $('route-' + id).querySelector('[data-action=confirm-channel]')?.focus()
      return
    case 'cancel-channel': state.change=null; render(); return
    case 'confirm-channel': {
      const {channel,on} = state.change
      await api(routePath(id),'PATCH',{enabledChannels:{[channel]:on},confirmRestart:true})
      state.change=null
      delete state.checks[id]
      await refresh()
      toast('访问渠道已更新')
      return
    }
    case 'verify':
      if (!confirm('已在 Android 手机上通过迅雷 App 连接并成功打开此应用？')) return
      await api(routePath(id,'mobile-verify'),'POST')
      await refresh(); draw(); toast('已记录手机验证时间'); return
    case 'logs': {
      const drawer=state.drawer
      state.logs[id]=(await api(appPath(id,'logs'))).logs
      if (state.drawer===drawer) {drawer.showLogs=true;draw()}
      return
    }
    case 'doctor': await refresh(true); toast('环境体检已完成'); return
    case 'register':
      await api('apps/adopt','POST',{id,mode:'readonly'}); closeDrawer(); await refresh(); navigate('apps'); toast('已关联原有 DSH'); return
    case 'takeover': {
      if (!confirm('备份并校验 OpenClaw 配置后，切换原 DSH 入口的负责插件。完成后需重新加载 Gateway。确认接管？')) return
      if (!app) await api('apps/adopt','POST',{id,mode:'readonly'})
      const result = await api(appPath(id,'takeover'),'POST')
      state.receipt = {id,...result}
      await refresh(); openDrawer('lifecycle',id); return
    }
    case 'remove':
      if (!confirm('取消这个应用的首页关联？原服务继续运行，控制台创建的入口将关闭。')) return
      await api(appPath(id),'DELETE',{}); closeDrawer(); await refresh(); toast('已取消首页关联'); return
    case 'start': case 'stop': case 'restart':
      if (action !== 'start' && !confirm(action === 'stop' ? '停止应用会断开当前连接。确认停止？' : '重启会短暂断开当前连接。确认重启？')) return
      await api(appPath(id,action),'POST'); await refresh(); draw(); toast('运行状态已更新'); return
    case 'rollback':
      if (confirm('恢复至 v' + version + ' 并重启应用？')) await followTask(await api(appPath(id,'rollback'),'POST',{version}))
      return
    case 'retry': await followTask(await api('tasks/' + id + '/retry','POST')); return
    case 'cancel-task':
      if (!confirm('确认取消此失败任务？')) return
      await api('tasks/' + id + '/cancel','POST'); await refresh(); return
    case 'use-origin': $('config-form').elements.lan.value=location.origin; $('config-form').elements.lanAlias.value=''; return
    case 'logout': await api('auth/logout','POST'); location.replace(loginUrl); return
  }
}
async function submit(form) {
  const data = new FormData(form), id = form.dataset.id
  if (form.id==='mkdir-form') {
    const picker=state.drawer
    if (picker?.type!=='directory' || !picker.list) return
    const result=await api('system/storage/mkdir','POST',{path:picker.list.path,name:String(data.get('name')||'').trim()})
    if (state.drawer===picker) await listDirectory(result.path)
    return
  }
  if (form.id==='access-form') return advanceWizard(form)
  if (form.id==='offline-form') {
    const choice=form.elements.artifact.selectedOptions[0]?.dataset
    if (!choice) throw new Error('请选择对应的安装包')
    const {templateId,version,strategy,sha256}=choice
    const sourcePath=String(data.get('sourcePath')||'').trim()
    if (!sourcePath.startsWith('/')) throw new Error('请填写 NAS 上以 / 开头的完整文件路径')
    const drawer=state.drawer
    await api('artifacts/import','POST',{templateId,version,strategy,sha256,sourcePath})
    if (state.drawer===drawer) { closeDrawer(); navigate('library') }
    toast('安装包已校验并保存，可从商店安装')
    return
  }
  if (form.id === 'install-form') {
    const options = {appId:data.get('appId'),version:data.get('version'),enabledChannels:{lan:data.has('lan'),mobile:data.has('mobile')}}
    if (data.get('strategy') !== 'auto') options.strategy = data.get('strategy')
    if (data.get('workspaceDir')?.trim()) options.workspaceDir = data.get('workspaceDir').trim()
    else if (data.get('dataRoot')?.trim()) options.dataRoot=data.get('dataRoot').trim()
    await followTask(await api('templates/' + form.dataset.template + '/install','POST',options))
  } else if (form.id === 'upgrade-form') {
    if (confirm('安装所选版本并重启应用？')) await followTask(await api(appPath(id,'upgrade'),'POST',{version:data.get('version')}))
  } else if (form.id === 'uninstall-form') {
    const app = state.apps.find(a=>a.id===id), purgeData = data.has('purge')
    if (purgeData && data.get('confirm') !== app.name) throw new Error('请准确输入应用名称以清除数据')
    if (!confirm(purgeData ? '确认永久删除此应用的专用数据并卸载？' : '卸载应用并保留会话和工作区文件？')) return
    await followTask(await api(appPath(id),'DELETE',{purgeData,confirmAppName:data.get('confirm') || ''}))
  } else if (form.id === 'config-form') {
    const channels = {}
    for (const channel of ['lan','mobile']) {
      const origin = data.get(channel).trim(), alias = data.get(channel+'Alias').trim()
      channels[channel] = {origin,...(alias ? {portlessHost:alias} : {})}
    }
    const currentChannel = channelForOrigin(state.config, location.origin)
    const update = confirmRestart => api('system/config','PATCH',{channels,confirmRestart})
    try { await update(false) } catch (err) {
      if (err.code !== 'RESTART_REQUIRED') throw err
      if (!confirm(err.message + '。确认应用配置并重启？')) return
      await update(true)
    }
    if (currentChannel && channels[currentChannel].origin !== location.origin) {
      location.assign(channels[currentChannel].origin + '/openclaw/console/'); return
    }
    state.checks = Object.create(null)
    await refresh(); toast('访问地址已保存')
  }
}
async function perform(fn,button) {
  if (waiting) return
  waiting = true
  if (button) button.disabled = true
  try { await fn() }
  catch (err) {
    if (err.taskId) { await followTask({taskId:err.taskId}); toast('此实例已有进行中的任务') }
    else toast(err.message)
  } finally { waiting = false; if (button) button.disabled = false }
}

document.addEventListener('click',event => {
  const target = event.target.closest('[data-action],[data-nav]')
  if (!target) return
  if (target.dataset.nav) { navigate(target.dataset.nav,target.dataset.section); return }
  if (target.dataset.action === 'close') { if (state.drawer?.type==='directory') endPicker(); else closeDrawer(); return }
  if (target.disabled) return
  if (!state.config && target.dataset.action !== 'refresh') return
  perform(()=>act(target),target.tagName==='BUTTON' ? target:null)
})
document.addEventListener('submit',event => {
  event.preventDefault()
  const form=event.target
  const errorField=form.querySelector('.form-error')
  if (errorField) errorField.hidden=true
  perform(async()=>{
    try { await submit(form) }
    catch(error) {
      if (!errorField?.isConnected || error.taskId) throw error
      errorField.textContent=error.message
      errorField.hidden=false
    }
  },event.submitter)
})
document.addEventListener('input',event=>{
  const field=event.target
  if (field.form?.id==='access-form' && state.drawer?.form.step===1) {
    if (field.name==='slug') state.drawer.form.manualSlug=!!field.value
    if (field.name==='name' && !state.drawer.form.manualSlug) field.form.elements.slug.value=suggestedSlug(field.value,state.apps)
  }
  if (['appId','workspaceDir','dataRoot'].includes(event.target.name)) updateInstall()
  if (event.target.name === 'purge') $('name-confirm').hidden = !event.target.checked
})
document.addEventListener('change',event=>{
  if (event.target.form?.id === 'install-form' && event.target.name==='version') updateInstall(true)

})
document.addEventListener('keydown',event=>{
  if (!state.drawer) return
  if (event.key === 'Escape') { if (state.drawer.type==='directory') endPicker(); else closeDrawer(); return }
  if (event.key !== 'Tab') return
  const focusable = [...$('drawer').querySelectorAll('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select,summary,a[href]')].filter(el=>el.getClientRects().length)
  if (event.shiftKey && document.activeElement === focusable[0]) { event.preventDefault(); focusable.at(-1)?.focus() }
  else if (!event.shiftKey && document.activeElement === focusable.at(-1)) { event.preventDefault(); focusable[0]?.focus() }
})
window.addEventListener('pagehide',()=> { for (const close of watchers.values()) close(); watchers.clear() })
window.addEventListener('pageshow',event=>{ if(event.persisted) refresh().catch(err=>toast(err.message)) })
for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML=icon(el.dataset.icon)
showNav()
refresh(true).then(()=>{
  if (location.hash==='#tasks') { history.replaceState(null,'','#apps'); openDrawer('tasks') }
}).catch(error=>{
  $('view').innerHTML='<div class="info-banner warn">' + esc(error.message) + '</div><div class="spaced">' + btn('重新连接','refresh') + '</div>'
})

