import { address, appIcon, installedIconName, storeIconName, btn, channelForOrigin, dateLabel, diagnostics, esc, formatBytes, icon, kv, label, mountOf, pill, styleFor } from './components.js'
import { guideView } from './guide.js'
import { settingsPanel } from './storage-settings.js'
import { storeInstances, storeInstanceStatus, storeManageAction, storeOpenLink, storeTaskStatus, storeUpdateButton, storeUpdateState } from './store-apps.js'

export const pages = {
  apps: ['我的应用', '查看运行状态，打开你的应用。', '我的应用'],
  library: ['迅雷 NAS 应用商店', '安装新工具，或接入已有网页。', '应用商店'],
  routes: ['访问与转发', '管理家里电脑和手机的访问入口。', '访问与转发'],
  guide: ['使用指南', '查看安装、手机连接和应用管理方法。', '使用指南'],
  settings: ['存储与设置', '设置访问地址，查看设备健康状况。', '存储与设置'],
}
export const defaultRegistryUrl = 'https://raw.githubusercontent.com/JiyeHoo/nas-app-store/main/index.json'

const nav = (text, page, style = '', section = '') =>
  `<button type="button" class="btn ${style}" data-nav="${page}" ${section ? 'data-section="' + section + '"' : ''}>${text}</button>`
const empty = (title, text, control = '') =>
  `<article class="settings-card view-empty"><h2>${title}</h2><p>${text}</p>${control}</article>`
const serviceDown = status => ['stopped','stopping','crashed','unhealthy'].includes(status)
const readOnly = app => app.managementMode === 'external-readonly'
function channelStatus(app, channel, report) {
  const device = channel === 'lan' ? '电脑' : '手机'
  if (!app.routing.enabledChannels[channel]) return [device + '已关','off']
  if (serviceDown(app.status)) return [device + '不可用','err']
  if (channel === 'lan' && report?.steps?.some(step => step.id !== 'mobile' && step.status === 'fail')) return ['电脑入口异常','err']
  if (app.status === 'running') {
    const verified = channel === 'mobile' ? app.verification?.mobileVerifiedAt : report?.steps?.find(step => step.id === 'lan')?.status === 'pass'
    if (verified) return [device + '可用','on']
  }
  return channel === 'mobile' ? ['手机待测试','warn'] : ['电脑待检查','warn']
}

function openControl(app, config, channel) {
  if (!channel) return btn('选择访问入口','manage-route',app.id,'primary')
  if (!app.routing.enabledChannels[channel]) {
    const where = channel === 'lan' ? '电脑入口' : '手机入口'
    return btn((readOnly(app) ? '查看' : '开启') + where, readOnly(app) ? 'manage-route' : 'enable-channel',
      app.id,'primary',`data-channel="${channel}"`)
  }
  const text = icon('open') + '打开应用'
  if (serviceDown(app.status)) return `<button type="button" class="btn primary" disabled title="服务当前不可用">${text}</button>`
  return `<a class="btn primary" href="${esc(address(app, config, channel))}" target="_blank" rel="noopener noreferrer">${text}</a>`
}

const finite = value => Number.isFinite(value)
const percent = value => finite(value) ? Math.max(0,Math.min(100,value)) : null
const pctText = value => value === null ? '—' : Math.round(value) + '%'

function ring(value, text, tone, title = '') {
  const progress = percent(value)
  const arc = progress > 0 ? `<circle class="gauge-arc" pathLength="100" cx="30" cy="30" r="24" stroke-dasharray="100" stroke-dashoffset="${100-progress}"/>` : ''
  return `<span class="gauge-wrap ${tone}" ${title ? 'title="' + esc(title) + '"' : ''}><svg class="gauge-svg" viewBox="0 0 60 60" aria-hidden="true"><circle class="gauge-bg" cx="30" cy="30" r="24"/>${arc}</svg>
    <strong class="gauge-val tnum">${esc(text)}</strong></span>`
}

function cpuHistory(samples) {
  const history = (samples || []).slice(-32).filter(finite)
  if (history.length < 2) return ''
  const points = history.map((sample,i) => (100*i/(history.length-1)).toFixed(1) + ',' + (19-percent(sample)*.18).toFixed(1)).join(' ')
  return `<svg class="spark-svg" viewBox="0 0 100 20" preserveAspectRatio="none" role="img" aria-label="最近 ${history.length} 次 CPU 占用采样">
    <polyline points="${points}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`
}

function metric({title,gauge,main,sub,extra='',details='',link=false}) {
  const tag = link ? 'button' : 'div'
  return `<${tag} class="metric-card" ${link ? 'type="button" data-nav="settings" title="管理存储空间"' : ''}>
    ${gauge}<span class="metric-info"><span class="metric-title">${title}${extra}</span>
    <strong class="metric-main">${esc(main)}</strong><small class="metric-sub">${esc(sub)}</small>${details}</span></${tag}>`
}

export function hardwareDashboard(state) {
  const {cpu={},memory={},gpu={}} = state.telemetry || {}
  const cp = percent(cpu.percent), mp = percent(memory.percent), gp = gpu.available ? percent(gpu.percent) : null
  const arch = state.doctor?.arch?.toUpperCase() || ''
  const processor = [arch,finite(cpu.cores) && cpu.cores > 0 ? cpu.cores + ' 核' : ''].filter(Boolean).join(' · ')
  const heat = finite(cpu.tempC) ? '<small>' + esc(Math.round(cpu.tempC)) + '°C</small>' : ''
  const enoughRam = finite(memory.totalBytes) && memory.totalBytes > 0 && finite(memory.usedBytes) && memory.usedBytes >= 0
  const dataDisks = state.storage?.volumes?.filter(v=>v.kind==='hdd') || []
  const disk = dataDisks.find(v=>v.isDefault) || dataDisks.find(v=>v.writable) || dataDisks[0]
  const system = state.storage?.volumes?.find(v=>v.kind==='system') || state.doctor?.disk
  const diskMeasured = disk?.totalBytes>0 && finite(disk.freeBytes) && disk.freeBytes>=0 && disk.freeBytes<=disk.totalBytes
  const used = diskMeasured && finite(disk.usedBytes) && disk.usedBytes>=0 && disk.usedBytes<=disk.totalBytes ? disk.usedBytes : diskMeasured ? disk.totalBytes-disk.freeBytes : null
  const dp = diskMeasured ? percent(100*used/disk.totalBytes) : null
  const load = finite(gpu.loadAvg1m) && gpu.loadAvg1m >= 0 ? gpu.loadAvg1m.toFixed(2) : ''
  return `<section class="telemetry-grid" id="hardware-dashboard" aria-label="设备实时性能">
    ${metric({title:'处理器 CPU',gauge:ring(cp,pctText(cp),'cpu'),main:processor || '处理器占用',sub:cp===null ? '等待采样' : '',extra:heat,details:cpuHistory(state.telemetryHistory)})}
    ${metric({title:'运行内存',gauge:ring(mp,pctText(mp),'ram'),main:enoughRam ? formatBytes(memory.usedBytes) : '等待读取',sub:enoughRam ? '已用 / 共 '+formatBytes(memory.totalBytes) : ''})}
    ${metric({title:'GPU / 图形引擎',gauge:ring(gp,gp===null ? load || '—' : pctText(gp),'gpu'),
      main:gp===null ? '系统负载' : gpu.name || '图形引擎',
      sub:gp===null ? (load ? '最近 1 分钟平均' : '等待采样') : (load ? '平均负载 ' + load : '图形占用率')})}
    ${metric({title:'机械硬盘数据盘',gauge:ring(dp,pctText(dp),'hdd',dp===null?'':'已用 '+pctText(dp)),main:dp===null ? state.storage ? '未取得数据盘容量' : '等待读取' : formatBytes(disk.freeBytes)+' 可用',
      sub:finite(system?.freeBytes) ? '系统盘可用 '+formatBytes(system.freeBytes) : '',extra:'<span class="disk-manage" aria-hidden="true">↗</span>',link:true})}
  </section>`
}

export function appMetrics(id,state) {
  const app = state.apps?.find(a=>a.id===id)
  const perf = state.telemetry?.apps?.[id]
  if (app?.status !== 'running' || app.managementMode !== 'managed' || !perf) return ''
  return [finite(perf.cpuPercent) && perf.cpuPercent>=0 ? 'CPU ' + perf.cpuPercent.toFixed(1) + '%' : '',
    finite(perf.rssBytes) && perf.rssBytes>=0 ? formatBytes(perf.rssBytes) : ''].filter(Boolean).join(' · ')
}

function appCard(app, state, channel) {
  const template = state.templates?.find(item => item.id === app.templateId)
  const report = state.checks?.[app.id] || app.verification?.lastRouteCheck
  const desc = readOnly(app) ? '已关联原有服务，保留原有会话与文件' : template?.shortDesc || template?.summary || '通过控制台访问 NAS 上的网页应用'
  const flags = ['lan','mobile'].map(key => {
    const [text,color] = channelStatus(app,key,report)
    const tone = {on:'ready',off:'off',warn:'pending',err:'error'}[color]
    return `<span class="dev-chip ${tone}" title="${text}">${icon(key === 'lan' ? 'lan' : 'phone')}<span aria-hidden="true">${key==='lan'?'电脑':'手机'}</span><span class="sr-only">${text}</span></span>`
  }).join('')
  const manage = app.managementMode === 'managed' ? '运行与版本管理' : '应用详情'
  return `<article class="app-card"><div class="app-card-top">${appIcon(installedIconName(app,template),52,template)}
    <span class="live-pill ${styleFor(app.status)}"><i></i>${esc(label(app.status))}</span></div>
    <div class="app-card-body"><h3>${esc(app.name)}</h3><p>${esc(desc)}</p></div>
    <div class="visual-badges"><span class="dev-icons">${flags}</span><span class="app-perf-mini tnum" data-app-metrics="${esc(app.id)}">${appMetrics(app.id,state)}</span></div>
    <div class="app-card-foot">${openControl(app,state.config,channel)}
    ${btn(icon('phone'),'phone',app.id,'icon-btn','aria-label="手机打开" title="手机打开"')}
    ${btn(icon('settings'),'lifecycle',app.id,'soft icon-btn',`aria-label="${manage}" title="${manage}"`)}</div></article>`
}

function appsView(state) {
  const channel = channelForOrigin(state.config,state.browserOrigin)
  const n = state.apps.length, running = state.apps.filter(item=>item.status==='running').length
  const more = `<section class="add-card"><span class="add-plus">${icon('plus')}</span><h3>${n ? '添加更多应用' : '添加你的第一个应用'}</h3>
    ${n ? '' : '<p>安装新工具，或关联 NAS 上已经运行的网页。</p>'}
    <div class="btn-group">${nav('去应用商店','library','sm')}${btn('接入其他应用','adopt','','sm ghost')}</div></section>`
  return hardwareDashboard(state)+`<div class="section-bar"><h2>已安装与关联的应用</h2><span>${running} 个运行中 / 共 ${n} 个</span></div>
    <div class="home-apps-grid">${state.apps.map(app => appCard(app,state,channel)).join('')}${more}</div>`
}

const catalogGroups = [['all','全部'],['ai','AI 助手'],['files','文件与影音'],['notes','笔记效率']]
export const plannedTemplates = [
  {id:'filebrowser',category:'files',icon:'files',name:'FileBrowser 网盘',shortDesc:'在浏览器中整理硬盘文件，上传文档、下载和预览视频。'},
  {id:'memos',category:'notes',icon:'notes',name:'Memos 私有笔记',shortDesc:'将文字、图片与灵感保存在自己的 NAS，手机也能随时查阅。'},
  {id:'navidrome',category:'files',icon:'music',name:'Navidrome 音乐库',shortDesc:'整理硬盘里的音乐，用浏览器播放自己的专辑与歌单。'},
  {id:'photos',category:'files',icon:'photos',name:'相册与图库浏览',shortDesc:'按时间浏览数据盘里的家庭照片，集中整理与保存原图。'},
].map(t=>({...t,summary:t.shortDesc,categoryLabel:new Map(catalogGroups).get(t.category)}))

function storeCard(t, state, planned) {
  const { doctor } = state
  const body = `<span class="store-mini-top">${appIcon(storeIconName(t),52,t)}<span><strong>${esc(t.name)}</strong><small>${esc(t.categoryLabel||'其他应用')}</small></span></span>
    <span class="store-mini-desc">${esc(t.shortDesc || t.summary)}</span>`
  const instances = storeInstances(t.id,state)
  const [installed] = instances
  if (installed) {
    const { app, url } = installed
    const stateLabel = app.managementMode === 'managed' ? '已安装' : '已关联'
    const status = url ? stateLabel : stateLabel + ' · ' + storeInstanceStatus(installed)
    const control = url ? storeOpenLink(url,'get-pill') :
      `<button type="button" class="get-pill soon" data-action="${storeManageAction(app)}" data-id="${esc(app.id)}">管理</button>`
    const updates = planned ? [] : instances.flatMap(({app}) => {
      const update = storeUpdateState(app,state.tasks)
      return update ? [{app,update}] : []
    })
    const [first] = updates
    const statusUpdate = updates.length > 1 ? (updates.some(({update})=>!update.task) ? '有更新' : '操作进行中') :
      first?.update.task ? storeTaskStatus(first.update.task) :
        first ? '有更新 · v' + first.update.version : ''
    const updateControl = updates.length > 1
      ? btn('查看更新','preview',t.id,'get-pill store-update-cta','aria-haspopup="dialog"')
      : first ? storeUpdateButton(first.app,first.update,'get-pill store-update-cta') : ''
    return `<article class="store-mini-card store-mini-installed"><button type="button" class="store-card-details" data-action="preview" data-id="${esc(t.id)}" aria-label="查看 ${esc(t.name)} 详情" aria-haspopup="dialog">${body}</button>
      <div class="store-mini-foot"><div class="store-card-status"><small class="${url?'available':''}">${esc(status)}</small>${first ? `<small class="store-update-status">${esc(statusUpdate)}</small>` : ''}</div>
      <div class="store-card-actions">${control}${updateControl}</div></div></article>`
  }
  const unsupported = t.compatible===false || Boolean(t.supportedArch?.length && doctor?.arch && !t.supportedArch.includes(doctor.arch))
  const status = planned ? '规划模板 · 预览' : unsupported ? '查看设备要求' : '可一键安装'
  return `<button type="button" class="store-mini-card" data-action="${planned || unsupported ? 'preview':'install'}" data-id="${esc(t.id)}" aria-haspopup="dialog" ${unsupported && !planned ? 'title="先手动接入已有服务"' : ''}>
    ${body}
    <span class="store-mini-foot"><small class="${planned||unsupported?'':'available'}">${status}</small><span class="get-pill${planned||unsupported?' soon':''}">${planned||unsupported ? '查看' : '获取'}</span></span></button>`
}

function libraryView(state) {
  const templates = state.templates || [], groups = new Map(catalogGroups)
  for (const t of templates) if (t.category && !groups.has(t.category)) groups.set(t.category,t.categoryLabel || '其他应用')
  const selected = groups.has(state.category) ? state.category : 'all'
  const shown = item => selected === 'all' || (item.category || 'other') === selected
  const planned = plannedTemplates.filter(item => !templates.some(t => t.id.toLowerCase() === item.id))
  const syncedAt = dateLabel(state.store?.fetchedAt)
  const storeStatus = syncedAt ? `${state.store.sourceStatus === 'synced' && !state.storeOffline ? '已同步' : '上次同步'} · ${esc(syncedAt)}` : '显示内置列表'
  const status = state.storeRefreshing ? '正在从 GitHub 读取应用列表' : (state.storeOffline ? '离线模式 · ' : '') + storeStatus
  const refresh = state.storeRefreshing ? '<span class="store-spinner" aria-hidden="true"></span>正在刷新…' : '刷新商店'
  return `<section class="store-banner"><div><h2>发现适合迅雷 NAS 的精选应用</h2><p>安装适合这台 NAS 的应用，也可以把已有的网页工具接入首页。</p></div>
    <div class="banner-btns">${btn(icon('link')+'接入其他应用','adopt','','btn-white')}${btn(icon('box')+'导入离线安装包','offline','','btn-frost')}</div></section>
    <div class="cat-bar"><div class="cats" role="group" aria-label="应用分类">${[...groups].map(([id,name]) =>
      `<button type="button" class="cat ${selected===id?'active':''}" aria-pressed="${selected===id}" data-action="filter-category" data-id="${esc(id)}">${esc(name)}</button>`).join('')}</div>
      <div class="store-sync"><small role="status">${status}</small>${btn(refresh,'refresh-store','','sm',state.storeRefreshing?'disabled aria-busy="true"':'')}</div></div>
    <div class="store-mini-grid">${templates.filter(shown).map(t=>storeCard(t,state,false)).join('')}${planned.filter(shown).map(t=>storeCard(t,state,true)).join('')}
    ${!templates.some(shown) && !planned.some(shown) ? empty('此分类暂无应用','浏览其他分类，或接入已有的服务。',btn('接入其他应用','adopt')) : ''}</div>`
}

const channelName = {lan:'家里电脑访问',mobile:'手机远程访问'}
const loginMode = {'dsh-token-exchange':'自动安全登录（使用 OpenClaw 令牌）','relay-gateway-session':'由控制台统一加登录锁','app-native-only':'使用应用自带的登录页'}

function accessNode(app,key,report) {
  const on = app.routing.enabledChannels[key], name = channelName[key]
  const [status] = channelStatus(app,key,report)
  return `<section class="flow-node ${on?'active':'inactive'}" id="channel-${esc(app.id)}-${key}" tabindex="-1"><div class="flow-node-top">
    <span class="flow-node-title">${icon(key==='lan'?'lan':'phone')}${key==='lan' ? '家里电脑' : '手机（迅雷）'}</span>
    <button type="button" class="switch" role="switch" aria-label="${esc(app.name)} · ${name}" aria-checked="${Boolean(on)}" data-action="toggle" data-id="${esc(app.id)}" data-channel="${key}" ${readOnly(app)?'disabled':''}><span class="switch-knob"></span></button></div>
    <div class="flow-node-sub">${status}</div></section>`
}

function beam(d,tone,on,checking) {
  const layers = ' d="' + d + '" vector-effect="non-scaling-stroke"'
  const state = on ? checking ? ' pulse-check' : '' : ' off'
  return `<path class="beam-track"${layers}/><path class="beam-glow ${tone}${state}"${layers}/>`
}

function wiring(app,check,side) {
  const {lan,mobile} = app.routing.enabledChannels
  const vertical = side === 'branch' ? beam('M30 0 C30 95 60 55 60 150','green',lan,check) + beam('M90 0 C90 95 60 55 60 150','blue',mobile,check) :
    beam('M60 0 L60 150','green',lan||mobile,check)
  const horizontal = side === 'branch' ? beam('M0 36 C55 36 65 75 120 75','green',lan,check) + beam('M0 114 C55 114 65 75 120 75','blue',mobile,check) :
    beam('M0 75 L120 75','green',lan||mobile,check)
  return `<svg class="beam-svg ${side}" viewBox="0 0 120 150" preserveAspectRatio="none" aria-hidden="true"><g class="beams-wide">${horizontal}</g><g class="beams-narrow">${vertical}</g></svg>`
}

function routeDetails(app,state,report) {
  const mode=app.routing.authMode
  return `<details class="adv-toggle"><summary>查看技术信息与高级转发规则</summary><div class="adv-details-grid">
    ${kv('电脑访问地址',address(app,state.config,'lan'))}${kv('手机访问地址',address(app,state.config,'mobile'))}
    ${kv('应用路径',mountOf(app))}${kv('本机服务地址',app.runtime.bindHost+':'+app.runtime.port)}
    ${kv('登录方式',Object.hasOwn(loginMode,mode)?loginMode[mode]:mode)}${kv('路径前缀',app.routing.stripPrefix?'移除入口前缀':'保留入口前缀')}
    ${kv('WebSocket 允许路径',app.routing.websocketPaths?.join('，')||'无')}${kv('兼容入口',app.routing.legacyAlias||'无')}</div>
    ${report ? diagnostics(report.steps) : ''}</details>`
}

function routesView(state) {
  if (!state.apps.length) return empty('还没有应用入口','安装或关联第一个应用后，即可在这里查看访问通路。',nav('去应用商店','library','primary'))
  return state.apps.map(app=>{
    const report = state.checks?.[app.id] || app.verification?.lastRouteCheck
    const change=state.change?.id===app.id && state.change, checking=state.checking===app.id
    const failed=report?.steps?.some(step=>step.status==='fail')
    const template=state.templates?.find(t=>t.id===app.templateId)
    const mark=appIcon(installedIconName(app,template),42,template)
    const hub=readOnly(app) ? ['原服务网关','沿用已有访问设置'] : ['安全门禁网关',app.routing.authMode==='app-native-only'?'由应用验证登录':'由网关验证登录']
    return `<article class="flow-card" id="route-${esc(app.id)}"><div class="flow-head"><div class="store-meta-row">${mark}<div><h2>${esc(app.name)} · 访问流向</h2>
      <small>${readOnly(app)?'原方式运行，入口由原服务管理。':'光线表示入口已开启，电脑与手机可分别设置。'}</small></div></div>
      ${btn(icon('bolt')+(checking?'正在检测…':'一键检测通路'),'check',app.id,'brand sm',checking?'disabled aria-busy="true"':'')}</div>
      <div class="flow-canvas"><div class="flow-stage"><div class="flow-col-left">${accessNode(app,'lan',report)}${accessNode(app,'mobile',report)}</div>
      ${wiring(app,checking,'branch')}<div class="flow-node gateway-hub"><span class="hub-shield">${icon('shield')}</span><b>${hub[0]}</b><small>${hub[1]}</small></div>
      ${wiring(app,checking,'trunk')}<div class="flow-node flow-target">${mark}<b>${esc(app.name)}</b><small>${esc(label(app.status))}</small></div></div></div>
      ${change?`<div class="banner warn spaced" role="status"><p>确定${change.on?'开启':'关闭'}「${channelName[change.channel]}」？${app.managementMode==='managed'&&app.templateId==='dsh'?'更新访问设置可能需要重启应用，当前连接会暂时中断，会话和文件会保留。':'另一个入口会保留原设置。'}</p>
        <div class="btn-group">${btn('确认变更','confirm-channel',app.id,'primary sm')}${btn('取消','cancel-channel',app.id,'sm')}</div></div>`:''}
      <div class="flow-legend"><span role="status">${checking?'正在检查应用、网关和访问入口…':report ? '上次检测 '+esc(dateLabel(report.checkedAt))+' · '+(failed?'有项目需要检查':'检测完成'):'尚未检测通路'}</span>
      <div class="btn-group">${btn('复制电脑地址','copy-lan',app.id,'ghost sm',app.routing.enabledChannels.lan?'':'disabled')}${btn(icon('phone')+'手机打开','phone',app.id,'ghost sm')}</div></div>
      ${routeDetails(app,state,report)}</article>`
  }).join('')
}

export { tasksView } from './progress.js'

function storeSettings(config) {
  const registryUrl = config.store?.registryUrl || defaultRegistryUrl
  return `<section class="settings-card" id="store-settings"><h2>应用商店与 GitHub 下载</h2>
    <p>所有安装包在安装前都会核验 SHA-256 指纹。</p>
    <form id="store-config-form"><div class="field-grid"><div class="field">
      <label for="registry-url">商店源地址</label>
      <input id="registry-url" type="url" name="registryUrl" value="${esc(registryUrl)}" required autocapitalize="none" spellcheck="false">
      </div><div class="field"><label for="github-mirror">GitHub 下载加速前缀（选填）</label>
      <input id="github-mirror" type="url" name="githubMirrorPrefix" value="${esc(config.store?.githubMirrorPrefix)}" autocapitalize="none" spellcheck="false" aria-describedby="github-mirror-note">
      <small id="github-mirror-note">留空时直连 GitHub。填写时使用你信任的 HTTPS 加速地址。</small></div></div>
      <p class="form-error" role="alert" hidden></p><div class="btn-group spaced"><button type="submit" class="btn primary">保存商店设置</button>${btn('恢复默认商店源','reset-store-source','','sm')}</div></form></section>`
}

export function networkSettings(state) {
  const {config, doctor, active, routes} = state
  const loaded = routes?.revision != null && String(routes.revision) === String(active)
  const disk = formatBytes(doctor?.disk?.freeBytes)
  const networkFields = ['lan','mobile'].map(key => `<div class="field"><label for="address-${key}">${key === 'lan' ? '家里电脑访问地址' : '手机迅雷中继地址'}</label>
    <input id="address-${key}" type="url" required name="${key}" value="${esc(config.channels[key].origin)}" autocapitalize="none" spellcheck="false">
    <small>${key === 'lan' ? '与 NAS 连在同一网络时，电脑浏览器使用的地址。' : '手机打开迅雷私有云后，同机浏览器使用的地址。'}</small></div>`).join('')
  const aliases = ['lan','mobile'].map(key => `<div class="field"><label for="alias-${key}">${key === 'lan' ? '电脑' : '手机'}入口省略端口时的 Host</label>
    <input id="alias-${key}" name="${key}Alias" value="${esc(config.channels[key].portlessHost || '')}" autocapitalize="none" spellcheck="false"></div>`).join('')
  return `<div class="settings-stack"><section class="settings-card"><h2>访问地址</h2><p>电脑与手机分别使用以下地址连接 NAS。</p>
    <form id="config-form"><div class="field-grid">${networkFields}</div>
    <details class="adv-toggle"><summary>高级网络兼容选项（一般无需修改）</summary><div class="field-grid">${aliases}</div></details>
    <div class="btn-group spaced"><button type="submit" class="btn primary">保存访问地址</button>${btn('使用当前浏览器地址','use-origin','','sm')}</div></form></section>
    ${storeSettings(config)}
    <section class="settings-card"><div class="channel-panel-top"><h2>设备健康状况</h2>${btn('重新检查','doctor','','sm')}</div>
      <div class="health-list"><div class="health-row"><span>设备环境</span><b>${doctor ? doctor.ok ? '基本检查通过' : '有项目需要检查' : '等待读取'}</b></div>
      <div class="health-row"><span>存储剩余</span><b class="tnum">${disk}</b></div>
      <div class="health-row"><span>访问设置</span><b>${loaded ? '已生效' : '等待确认'}</b></div></div>
      <details class="adv-toggle"><summary>查看技术信息与检测明细</summary><div class="adv-details-grid">${kv('已发布配置版本',routes?.revision ?? '—')}${kv('网关已加载版本',active || '—')}</div>${diagnostics(doctor?.checks)}</details></section>
    <section class="settings-card"><div class="channel-panel-top"><h2>当前会话</h2>${btn('退出控制台','logout','','sm')}</div></section></div>`
}

function settingsView(state) {
  return settingsPanel(state) + networkSettings(state)
}

export const views = { apps: appsView, library: libraryView, routes: routesView, guide: guideView, settings: settingsView }
