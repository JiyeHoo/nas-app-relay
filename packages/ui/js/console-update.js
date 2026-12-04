import { btn, dateLabel, esc, formatBytes, pill } from './components.js'

export const updateActive = update => ['downloading','verifying','staging','switching','recovering'].includes(update?.tx?.phase)
const action = (label,id,style='sm',disabled=false) => btn(label,id,'',style,disabled?'disabled':'')
const ver = value => 'v' + esc(value)
const phaseLabel = {
  downloading:'正在下载安装包',verifying:'正在验证和解压安装包',staging:'正在准备新版本',
  switching:'正在切换版本，控制台与托管应用正在重连',recovering:'正在恢复旧版',
}

export function updateNotice(data) {
  if (!data) return null
  if (updateActive(data)) return ['正在更新','']
  if (data.tx?.phase === 'rolled_back') return ['已回滚 '+ver(data.version),'warn']
  if (data.tx?.phase === 'recovery_failed') return ['更新需要处理','warn']
  if (data.pluginAligned === false) return ['待重载网关','warn']
  if (data.candidate && data.candidate.version !== data.config.skippedVersion) return ['有新版 '+ver(data.candidate.version),'']
  return null
}

function progress(data) {
  const {tx}=data
  if (!updateActive(data)) return ''
  return `<div class="info-banner console-update-progress" role="status"><strong>${phaseLabel[tx.phase]}</strong>
    <progress aria-label="更新进度"></progress><small>${tx.toVersion ? ver(tx.fromVersion)+' → '+ver(tx.toVersion) : '应用中心版本更新'}</small></div>`
}

function result(data) {
  if (data.pluginAligned === false && !updateActive(data)) return `<div class="info-banner warn"><strong>控制台已更新，等待重载 OpenClaw Gateway</strong>
    <p>在迅雷私有云打开「OpenClaw → 配置调整 → 服务管理」，暂停后恢复运行。重载期间，OpenClaw 页面会短暂断开。</p></div>`
  const phase=data.tx?.phase
  if (['failed','rolled_back','recovery_failed'].includes(phase)) return `<div class="info-banner warn" role="status">
    <strong>${{failed:'更新失败',rolled_back:'更新失败，已恢复 '+ver(data.version),recovery_failed:'更新需要处理'}[phase]}</strong>
    <p>${esc(data.tx.error || '')}</p></div>`
  if (data.checkError) return `<div class="info-banner warn" role="status">${esc(data.checkError)}</div>`
  return ''
}

export function consoleUpdateCard(state) {
  const data=state.consoleUpdate
  if (!data) return ''
  const { config, candidate, previous }=data
  return `<section class="settings-card console-update-card" id="console-update-card">
    <div class="channel-panel-top"><h2>应用中心版本与更新</h2>${pill(ver(data.version),'on')}</div>
    <p class="console-update-meta">${data.releaseHash ? '发行 '+esc(data.releaseHash.slice(0,8))+' · ' : ''}
    ${data.managedByGateway ? 'Gateway 托管' : '独立守护进程'} · ${data.mirror ? '制品加速已设置' : 'GitHub 下载'}
    ${data.pluginAligned === true ? ' · 插件已对齐' : ''}</p>
    <p>${data.fetchedAt ? '上次检查 '+esc(dateLabel(data.fetchedAt)) : '等待首次检查'}</p>
    ${result(data)}${progress(data)}
    ${candidate && !updateActive(data) ? `<p><strong>发现新版 ${ver(candidate.version)}</strong>${config.skippedVersion===candidate.version?' · 已忽略顶栏提醒':''}</p>`:''}
    <div class="console-update-option"><span>自动检查更新</span><button type="button" class="switch" role="switch"
      aria-label="自动检查更新" aria-checked="${config.checkEnabled}" data-action="console-update-toggle"><span class="switch-knob"></span></button></div>
    <div class="console-update-option"><span>自动安装更新<small>更新需要手动确认</small></span>
      <button type="button" class="switch" role="switch" aria-label="自动安装更新" aria-checked="false" disabled><span class="switch-knob"></span></button></div>
    <div class="console-update-actions">${action(data.checking ? '正在检查…' : '立即检查更新','console-update-check','sm',data.checking)}
    ${candidate || updateActive(data) || data.pluginAligned===false ? action('打开更新详情','console-update-open','sm') : ''}
    ${action('离线包更新','console-update-offline','sm',updateActive(data))}
    ${previous ? action('回滚到 '+ver(previous.version),'console-update-rollback','sm',updateActive(data)||data.busy) : ''}</div>
  </section>`
}

export function consoleUpdateDrawer(state) {
  const data=state.consoleUpdate
  const candidate=data?.candidate
  const mode=state.drawer?.id
  let body='', footer=''
  if (!data) body='<p>正在读取版本信息…</p>'
  else if (updateActive(data)) body=progress(data)
  else if (['confirm','offline','rollback'].includes(mode)) {
    const offline=mode==='offline', rollback=mode==='rollback'
    body=`<form id="console-update-form" class="console-update-form">
      <p>${offline ? '输入已放到 NAS 上的官方 GitHub Release 安装包与 SHA256SUMS 内的摘要。'
       : rollback ? '回滚 '+ver(data.version)+' → '+ver(data.previous?.version) : '更新 '+ver(data.version)+' → '+ver(candidate?.version)}</p>
      ${offline ? `<label>安装包绝对路径<input name="sourcePath" type="text" placeholder="/path/nas-app-relay-console.tar.gz" required></label>
      <label>SHA-256<input name="sha256" type="text" pattern="[a-fA-F0-9]{64}" minlength="64" maxlength="64" required></label>`:''}
      <div class="info-banner warn">切换期间控制台与托管应用会短暂断开，请先保存工作。
      ${offline || data.pluginAligned===false || (mode==='confirm' && candidate?.pluginChanged) ? ' 包含插件变更时需重载 OpenClaw Gateway。':''}</div>
      <p class="form-error" role="alert" hidden></p></form>`
    footer=action('返回','console-update-open')+`<button type="submit" form="console-update-form" class="btn primary" ${data.busy?'disabled':''}>${rollback?'确认回滚':'确认更新'}</button>`
  } else {
    body=result(data)
    if (candidate) {
      body+=`<h3>${ver(data.version)} → ${ver(candidate.version)}</h3><p>${esc(candidate.summary)}</p>
      <ul>${candidate.highlights.map(item=>'<li>'+esc(item)+'</li>').join('')}</ul>
      <p>${formatBytes(candidate.artifact.bytes)} · ${candidate.pluginChanged?'包含插件变更，可能需要重载 OpenClaw Gateway':'重启控制台与托管应用'}</p>
      <p>自动安装已关闭，需手动确认。</p><a href="${esc(candidate.releaseNotesUrl)}" target="_blank" rel="noopener noreferrer">查看发布说明</a>
      ${data.busy ? '<p class="info-banner warn">请等正在执行的应用操作结束后再更新。</p>' : ''}
      ${candidate.compatible ? '' : '<p class="info-banner warn">新版需要 Node.js '+ver(candidate.minNodeVersion)+' 或更高版本。</p>'}`
      footer=(data.busy ? action('查看安装进度','tasks') : action('稍后提醒','close')+action('忽略此版本','console-update-skip'))+
        action('立即更新','console-update-confirm','primary',data.busy || !candidate.compatible)
    } else {
      body+='<p>当前版本 '+ver(data.version)+(data.fetchedAt&&!data.checkError?'，已是最新。':'。')+'</p>'
      footer=action('立即检查更新','console-update-check','sm',data.checking)+action('离线包更新','console-update-offline','sm')
    }
  }
  return `<header class="drawer-head"><div><h2 id="drawer-title">应用中心本体更新</h2></div>
    <button type="button" data-action="close" class="btn ghost icon-btn" aria-label="关闭">×</button></header>
    <div class="drawer-body console-update-drawer">${body}</div>${footer ? '<footer class="drawer-foot">'+footer+'</footer>' : ''}`
}
