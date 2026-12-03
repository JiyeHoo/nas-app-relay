import { address, appIcon, installedIconName, storeIconName, btn, dateLabel, esc, formatBytes, kv, label, mountOf, pill, styleFor } from './components.js'
import { importChoices, strategyFits, suggestedSlug, wizardBody, wizardFooter } from './access-wizard.js'
import { plannedTemplates } from './views.js'
import { tasksView } from './progress.js'
import { gallery } from './store-previews.js'
import { qrSvg } from './qrcode.js'
import { storeInstances, storeInstanceStatus, storeManageAction, storeOpenLink, storeTaskStatus, storeUpdateButton, storeUpdateState } from './store-apps.js'

const close = btn('关闭','close')
function shell(title, content, footer = close) {
  return `<div class="drawer-head"><h3 id="drawer-title">${esc(title)}</h3>${btn('✕','close','','ghost icon-only','aria-label="关闭抽屉"')}</div>
  <div class="drawer-body">${content}</div><div class="drawer-foot">${footer}</div>`
}
function phone(app, state) {
  const id = app.id, url = address(app,state.config,'mobile')
  const running = app.status === 'running', verified = running && app.verification?.mobileVerifiedAt
  if (!app.routing.enabledChannels.mobile) return shell('手机打开','<div class="info-banner">这个应用的手机入口已关闭。</div>',
    close + btn('查看访问控制','manage-route',id,'primary'))
  return shell('用手机打开',`<div class="app-title-row"><h4>${esc(app.name)}</h4>${pill(verified?'手机可用':'手机待测试',verified?'ok':'warn')}</div>
    <div class="check-row"><div><b>1. 先在迅雷私有云打开 OpenClaw</b><span>在 Android 手机上的迅雷 App 选中这台 NAS，等 OpenClaw 页面加载。</span></div></div>
    <div class="check-row"><div><b>2. 在同一部手机的浏览器打开应用</b><span>保持迅雷 App 连接。在手机浏览器中粘贴地址，也可以用手机扫描电脑上的二维码。</span></div></div>
    <div class="qr-card">${qrSvg(url)}<div><b>手机入口</b><p class="channel-url">${esc(url)}</p>${btn('复制手机地址','copy-mobile',id,'sm')}</div></div>
    <p class="muted">${verified?'上次测通 '+esc(dateLabel(verified)):'在手机上登录并使用应用后，点下方按钮记录结果。'}</p>`,
    close + btn(running?'我已测通':'请先启动应用','verify',id,'primary',running?'':'disabled'))
}
export function drawerPerf(state,id) {
  const app=state.apps.find(item=>item.id===id)
  if (app?.status!=='running') return '应用当前没有运行'
  const usage=state.telemetry?.apps?.[id]
  if (!usage || !Number.isFinite(usage.rssBytes)) return '正在等待读取应用占用'
  return (Number.isFinite(usage.cpuPercent)?'CPU '+usage.cpuPercent.toFixed(1)+'% · ':'')+'内存 '+formatBytes(usage.rssBytes)
}
function volumeFor(path,storage) {
  if (!path) return null
  return (storage?.volumes || []).filter(v=>path===v.mountPoint || path.startsWith(v.mountPoint.replace(/\/$/,'')+'/'))
    .sort((a,b)=>b.mountPoint.length-a.mountPoint.length)[0]
}
const versionsFor = (template,device) => (template?.versions || []).filter(v=>v.strategies?.some(s=>strategyFits(s,device)))
function lifecycle(app,state) {
  const id = app.id, managed = app.managementMode==='managed'
  const template = state.templates.find(t=>t.id===app.templateId)
  const update = storeUpdateState(app,state.tasks)
  const versionStatus = update?.task ? storeTaskStatus(update.task) :
    update ? '可更新到 v'+esc(update.version) : '商店暂无可用更新'
  const heading = `<div class="app-title-row">${appIcon(installedIconName(app,template),42,template)}<h4>${esc(app.name)}</h4>${pill(label(app.status),styleFor(app.status))}</div>`
  const links = `<h4>访问地址</h4>${['lan','mobile'].filter(ch=>app.routing.enabledChannels[ch]).map(ch=>
    `<div class="check-row"><div><b>${ch==='lan'?'家里电脑':'手机'}</b><span class="channel-url">${esc(address(app,state.config,ch))}</span></div>${btn('复制','copy-'+ch,id,'sm')}</div>`).join('') || '<p>两个入口均已关闭。</p>'}`
  const tech = `<details class="adv-accordion"><summary>查看技术信息</summary>${kv('运行地址',app.runtime.bindHost+':'+app.runtime.port)}${kv('入口路径',mountOf(app))}${kv('登录方式',app.routing.authMode)}</details>`
  if (!managed) {
    const readonly = app.managementMode==='external-readonly'
    return shell('应用详情',heading +
      (readonly?'<p>应用按原方式运行。原来的会话、设置和工作文件都在，可以继续从首页打开。</p>':'<p>控制台管理这个应用的访问入口。应用仍由原来的服务启动和更新。</p>') + links +
      (readonly && app.external?.takeoverAvailable!==false?'<div class="check-row"><div><b>交给控制台管理入口</b><span>切换时需要重新加载一次 OpenClaw。</span></div>'+btn('切换','takeover',id,'sm')+'</div>':'') +
      (state.receipt?.id===id?'<div class="info-banner">'+esc(state.receipt.message)+'<details><summary>备份位置</summary>'+esc(state.receipt.backupPath)+'</details></div>':'') + tech,
      btn('取消首页关联','remove',id,'danger') + close)
  }
  const path = app.runtime.workspaceDir
  const volume = app.runtime.workspaceStorage?.volumeId
    ? state.storage?.volumes?.find(v=>v.id===app.runtime.workspaceStorage.volumeId) : volumeFor(path,state.storage)
  const disk = volume?.kind==='hdd'?'机械硬盘':volume?.kind==='system'?'系统盘':'工作目录'
  const last = app.previousVersions?.[0]
  const toggle = app.status==='running' ? btn('停止','stop',id,'sm') : btn('启动','start',id,'sm',app.status==='starting'?'disabled':'')
  return shell('管理 · '+app.name,`<section class="manage-card"><div><h4>${esc(label(app.status))}</h4><p class="tnum" data-drawer-perf data-id="${esc(id)}">${esc(drawerPerf(state,id))}</p></div>
    <div class="btn-group">${toggle}${btn('重启','restart',id,'sm')}</div></section>
    <section class="manage-card"><div><h4>数据存放 · ${disk}</h4><p class="folder-path">${esc(path || '暂未取得目录')}</p></div>
    ${btn('切换目录','browse-storage',id,'sm','data-purpose="app"')}</section>
    <section class="manage-card version-card"><div class="version-top"><div><h4>当前版本 · v${esc(app.currentVersion)}</h4>
    <p>${versionStatus}</p></div>
    ${update ? storeUpdateButton(app,update,'brand sm') : ''}</div>
    ${last?`<div class="version-back"><span>已保留上一版 v${esc(last)}</span>${btn('回到旧版','rollback',id,'sm ghost','data-version="'+esc(last)+'"')}</div>`:''}</section>
    <details class="adv-accordion lifecycle-advanced"${state.drawer?.showLogs ? ' open' : ''}><summary>高级操作 · 日志、访问地址与卸载</summary>
    ${links}${tech}${(app.previousVersions||[]).slice(1).map(v=>btn('回退到 v'+esc(v),'rollback',id,'sm','data-version="'+esc(v)+'"')).join('')}
    ${template?.firstUseHint?'<p>'+esc(template.firstUseHint)+'</p>':''}
    <div class="channel-top"><h4>运行日志</h4>${btn('读取日志','logs',id,'sm')}</div>
    ${state.logs[id]?'<pre class="terminal-log">'+esc(state.logs[id].join('\n')||'暂无运行日志')+'</pre>':''}
    <details class="adv-accordion"><summary>卸载应用</summary><form id="uninstall-form" data-id="${esc(id)}"><p>默认保留会话、设置和工作区文件。</p><label class="choice"><input type="checkbox" name="purge">同时删除这个应用的专用数据</label><label class="form-field" id="name-confirm" hidden>输入完整应用名称以确认清除数据<input name="confirm" autocomplete="off" placeholder="${esc(app.name)}"></label><button class="btn danger">卸载应用</button></form></details></details>`)
}

function storeDetailHead(template, subtitle) {
  return `<div class="store-detail-head">${appIcon(storeIconName(template),52,template)}<div><h4>${esc(template.name)}</h4><p>${esc(template.categoryLabel || '应用')} · ${esc(subtitle)}</p></div></div>`
}

function installedDetail(template,instances,state,planned = false) {
  const [{ app, url }] = instances
  const status = app.managementMode === 'managed' ? '已安装' : '已关联'
  const body = storeDetailHead(template,status) + gallery(template,planned) + `<p>${esc(template.shortDesc || template.summary)}</p>
    <section aria-label="已安装与关联的应用">${instances.map((instance,index)=>{
      const { app:row, url:target } = instance
      const update = planned ? null : storeUpdateState(row,state.tasks)
      const version = row.currentVersion && 'v'+row.currentVersion + (update?.version && !update.task ? ' → v'+update.version : '')
      const detail = [instances.length > 1 && row.id, version, update?.task && storeTaskStatus(update.task), storeInstanceStatus(instance)].filter(Boolean).join(' · ')
      const control = !index ? '' : target ? storeOpenLink(target,'btn sm') : btn('管理',storeManageAction(row),row.id,'sm')
      const actions = control + (update ? storeUpdateButton(row,update,'brand sm') : '')
      return `<div class="check-row store-instance-row"><div><b>${esc(row.name)}</b><span>${esc(detail)}</span></div>${actions ? '<div class="btn-group">'+actions+'</div>' : ''}</div>`
    }).join('')}</section>`
  const manage = btn('管理',url ? 'lifecycle' : storeManageAction(app),app.id,url?'':'primary')
  return shell('应用详情',body,close+manage+(url?storeOpenLink(url,'btn primary'):''))
}

function confirmStoreUpdate(app,state) {
  const update = storeUpdateState(app,state.tasks)
  if (update?.task)
    return shell('更新应用',`<p role="status">${storeTaskStatus(update.task)}。完成后可以继续在商店更新应用。</p>`,close+storeUpdateButton(app,update,'primary'))
  if (!update)
    return shell('更新应用','<p role="status">这个应用当前没有可用更新。可以刷新商店后再查看。</p>')
  const template = state.templates.find(item=>item.id===app.templateId)
  const impact = app.status === 'running' ? '更新会短暂重启应用。' : '更新成功后会启动应用。'
  return shell('更新应用',
    `<div class="app-title-row">${appIcon(installedIconName(app,template),42,template)}<h4>${esc(app.name)}</h4></div>
    <div class="store-upgrade-versions">
      <div class="kv-box"><small>当前版本</small><div>v${esc(app.currentVersion)}</div></div>
      <span aria-hidden="true">→</span>
      <div class="kv-box"><small>目标版本</small><div>v${esc(update.version)}</div></div>
    </div>
    <p>${impact} 工作区和数据目录会保留。更新失败时会尝试恢复到当前版本。</p>
    <form id="store-upgrade-form" data-id="${esc(app.id)}">
      <input type="hidden" name="fromVersion" value="${esc(app.currentVersion)}">
      <input type="hidden" name="version" value="${esc(update.version)}">
      <p class="form-error" role="alert" hidden></p>
    </form>`,
    btn('取消','close')+'<button type="submit" form="store-upgrade-form" class="btn primary">确认更新</button>')
}

function install(template,state) {
  const reserved = state.apps.some(app=>app.id===template.id || app.routing?.slug===template.id)
  const id = reserved ? suggestedSlug(template.id,state.apps) : template.id
  const root = state.doctor?.root || state.config.relayRoot
  const versions = versionsFor(template,state.doctor)
  const version = versions.find(v=>v.version===template.defaultVersion)?.version ?? versions[0]?.version ?? template.defaultVersion
  const unavailable = !versions.length || template.compatible===false || (template.supportedArch?.length && state.doctor?.arch && !template.supportedArch.includes(state.doctor.arch))
  const storage = state.storage, defaultVolume = storage?.volumes?.find(v=>v.isDefault)
  const hdd = defaultVolume?.kind==='hdd', folder = storage?.defaultDataRoot
  const browse = btn('选择文件夹','browse-storage',template.id,'sm','data-purpose="install"')
  const mountWarning = folder && storage.defaultAvailable === false ? '默认数据目录暂时不可用，请重新连接数据盘或选择其他目录。' : ''
  const lowSpace = defaultVolume?.kind==='system' && Number.isFinite(defaultVolume.freeBytes) && defaultVolume.freeBytes<2e9 ? '系统盘剩余不足 2 GB，建议选择机械硬盘。' : ''
  const permissions = template.storage?.permissionsNote || '登录者可以在已有目录中读写文件。'
  const body = `${storeDetailHead(template,'v'+version)}
    ${gallery(template,false)}<p>${esc(template.shortDesc||template.summary)}</p>
    <form id="install-form" data-template="${esc(template.id)}" data-root="${esc(root||'')}" data-incompatible="${Boolean(unavailable)}">
    <div class="storage-picker-row"><div><b>数据存放位置 · <span data-storage-kind>${hdd?'机械硬盘':defaultVolume?'系统盘':'默认目录'}</span></b>
      <input name="dataRoot" type="hidden"><small>预计目录 · 重名时新建独立文件夹</small><p class="folder-path" data-storage-preview>${esc(folder||'使用当前默认目录')}</p></div>${browse}</div><div data-storage-warning class="info-banner warn" ${mountWarning||lowSpace?'':'hidden'}>${mountWarning||lowSpace}</div>
    <div class="store-channels"><label class="check-row"><div><b>开放电脑访问</b><span>家里网络可用</span></div><input type="checkbox" name="lan" checked></label>
    <label class="check-row"><div><b>开放手机访问</b><span>通过迅雷 App 连接</span></div><input type="checkbox" name="mobile"></label></div>
    <details class="adv-accordion" id="install-advanced"><summary>高级安装选项</summary>
    <label class="form-field">安装版本<select name="version">${versions.map(v=>`<option value="${esc(v.version)}" ${v.version===version?'selected':''}>${esc(v.version)}</option>`).join('')}</select></label>
    <label class="form-field">网址短名<input name="appId" value="${esc(id)}" required pattern="[a-z](?:[a-z0-9\\-]{0,61}[a-z0-9])?" maxlength="63" autocomplete="off"></label>
    <label class="form-field">安装方式<select name="strategy"><option value="auto">自动选择</option></select></label>
    <div class="kv-box"><small>安装目录</small><div id="install-dirs"></div></div><div class="kv-box"><small>访问路径</small><div id="install-preview"></div></div>
    ${template.storage?.allowCustomNasMount?`<label class="form-field">直接使用已有工作目录<input name="workspaceDir" placeholder="留空使用上方的数据目录"></label><p>${esc(permissions)}</p>`:''}</details></form>
    ${unavailable?'<div class="info-banner warn">'+esc(template.compatibilityReason || '当前设备不支持此模板。')+'</div>':''}`
  return shell('应用详情',body,close+`<button type="submit" form="install-form" class="btn primary" ${unavailable?'disabled':''}>立即安装</button>`)
}
function preview(state,id) {
  const published=state.templates.find(t=>t.id===id)
  const item=published || plannedTemplates.find(t=>t.id===id)
  if (!item) return shell('应用详情','<p>找不到这个预告模板。</p>')
  const instances = storeInstances(id,state)
  if (instances.length) return installedDetail(item,instances,state,!published)
  return shell('应用详情',`${storeDetailHead(item,published?'设备要求':'下期上架')}
    ${gallery(item,!published)}<p>${esc(item.shortDesc || item.summary)}</p><p class="muted">${esc(published?.compatibilityReason || '已有这个服务时，可以先将它关联到迅雷 NAS 应用中心。')}</p>`,close+btn('先手动接入已有服务','adopt','','brand'))
}

function offline(state) {
  const choices=importChoices(state.templates,state.doctor)
  return shell('导入离线安装包',`<p>先把下载好的官方安装包放到 NAS。选择匹配的版本并填写文件位置，校验成功后即可从商店安装。</p>
    <form id="offline-form"><label class="form-field">应用、版本和安装方式<select required name="artifact">${choices.map((c,i)=>`<option value="${i}" data-template-id="${esc(c.templateId)}" data-version="${esc(c.version)}" data-strategy="${esc(c.strategy)}" data-sha256="${esc(c.sha256)}">${esc(c.name)} · ${esc(c.version)} · ${esc(c.label)}</option>`).join('')}</select></label>
    <label class="form-field">安装包在 NAS 上的位置<input required name="sourcePath" autocomplete="off" placeholder="/srv/downloads/文件名"><small>填写 OpenClaw 可读取的完整文件路径。</small></label><p class="form-error" role="alert" hidden></p></form>`,
    close+`<button class="btn primary" type="submit" form="offline-form" ${choices.length?'':'disabled'}>校验并导入缓存</button>`)
}
export function drawerContent(state) {
  const {type,id,form} = state.drawer
  if (type==='tasks') return shell(id?'操作进度':'操作记录',tasksView(state),
    id && state.drawer.fromHistory ? btn('返回操作记录','task-history') : close)
  if (type==='adopt') return shell('接入新的网页应用',wizardBody(state),wizardFooter(form))
  if (type==='offline') return offline(state)
  if (type==='preview') return preview(state,id)
  if (type==='install') {
    const template=state.templates.find(t=>t.id===id)
    if (!template) return shell('安装应用','<p>此模板已下架。</p>')
    const instances = storeInstances(id,state)
    return instances.length ? installedDetail(template,instances,state) : install(template,state)
  }
  const app=state.apps.find(a=>a.id===id)
  if (!app) return shell('应用详情','<p>这个应用已从首页移除。</p>')
  if (type==='store-upgrade') return confirmStoreUpdate(app,state)
  return type==='phone'?phone(app,state):lifecycle(app,state)
}
