import { btn, esc, formatBytes, icon } from './components.js'

function volumeCard(v, storage) {
  const system = v.kind === 'system'
  const total = v.totalBytes, free = v.freeBytes
  const capacity = Number.isFinite(total) && Number.isFinite(free) && total > 0 && free >= 0 && free <= total
  const used=Number.isFinite(v.usedBytes)?v.usedBytes:total-free
  const path = v.isDefault ? storage.defaultDataRoot : v.browseRoot || v.mountPoint
  const title = system ? '系统盘 · 私有区' : '机械硬盘 · 迅雷 NAS 数据盘'
  return `<article class="disk-card ${system?'system':'hdd'} ${v.isDefault?'selected':''}">
    <div class="disk-card-head"><span class="drive-mark">${icon(system?'server':'disk')}</span><div><h3>${title}</h3>
    <span class="drive-path">${esc(path)}</span></div>${v.isDefault?'<span class="drive-default">默认数据盘</span>':''}</div>
    <div class="disk-capacity">${v.unavailable?'<b>挂载无法读取</b>':`<span>已用 ${capacity?formatBytes(used):'—'} / 共 ${formatBytes(total)}</span><b>剩余 ${formatBytes(free)}</b>`}</div>
    ${capacity?`<progress max="${total}" value="${used}" aria-label="已用容量"></progress>`:''}
    <div class="disk-foot"><span>${system?'保存密钥、配置和程序。NE200 通常使用 eMMC。':'存放应用文档、照片、音乐和安装包'}</span>
    ${v.writable && (!system || !v.isDefault)?btn(system?'选择系统盘':'选择文件夹','browse-storage','','sm',`data-purpose="default" data-path="${esc(v.browseRoot||v.mountPoint)}"`):''}</div></article>`
}

export function storageDetails(storage) {
  const volumes = storage?.volumes || []
  const system = volumes.find(v=>v.kind==='system')
  const hdds = volumes.filter(v=>v.kind==='hdd')
  const primary = hdds.find(v=>v.isDefault) || hdds.find(v=>v.writable) || hdds[0]
  const more = hdds.filter(v=>v!==primary)
  const lowSpace = system?.isDefault && Number.isFinite(system.freeBytes) && system.freeBytes<2e9
  const diskCards = [primary,system].filter(Boolean).map(v=>volumeCard(v,storage)).join('')
  const disconnected = hdds.some(v=>v.unavailable)
  return `${storage?.stale?'<div class="info-banner warn">暂时无法刷新存储信息，请稍后重试。</div>':''}
    ${disconnected?'<div class="info-banner warn">数据盘挂载无法读取。若迅雷私有云里仍能访问文件，可暂停并恢复 OpenClaw，再查看存储状态。</div>':''}
    ${storage?.defaultAvailable===false && !storage.stale && !primary?.unavailable?'<div class="info-banner warn">上次选定的数据目录暂时不可用。请检查挂载，或重新选择可写的数据盘。</div>':''}
    ${lowSpace?'<div class="info-banner warn">系统盘可用空间不足 2 GB，建议把新应用的数据放到机械硬盘。</div>':''}
    ${diskCards?`<div class="drive-grid">${diskCards}</div>`:storage?.stale?'':'<p class="info-banner">正在读取设备的存储信息。</p>'}
    ${storage && !storage.stale && !primary?'<p class="storage-note">尚未找到可写的迅雷 NAS 数据卷。请在迅雷私有云的 OpenClaw 配置中允许访问 NAS 文件夹，再刷新设备信息。</p>':''}
    ${more.length?`<details class="storage-more"><summary>其他已挂载的共享目录（${more.length}）</summary><div class="drive-grid">${more.map(v=>volumeCard(v,storage)).join('')}</div></details>`:''}`
}

export function settingsPanel(state) {
  const options=[['light','浅色'],['dark','深色'],['system','跟随系统']]
  const theme=state.preference||'system'
  return `<section class="storage-settings"><header class="storage-heading"><h2>存储空间与数据目录</h2>
    <p>把应用文件放到迅雷 NAS 数据盘，照片、音乐和文档也能从迅雷私有云的文件管理打开。</p></header>
    <div id="storage-details" tabindex="-1">${storageDetails(state.storage)}</div>
    <article class="appearance-card"><div><h3>界面外观</h3><p>选择这台设备打开迅雷 NAS 应用中心时的主题。</p></div>
      <div class="theme-choices" role="group" aria-label="界面外观">${options.map(([value,name])=>`<button type="button" data-action="theme" data-id="${value}" aria-pressed="${theme===value}"><span aria-hidden="true" class="theme-window ${value}"><i></i><i></i><i></i></span>${name}</button>`).join('')}</div></article></section>`
}

export function directoryPicker(state) {
  const d=state.drawer, storage=state.storage
  const volumes=(storage?.volumes||[]).filter(v=>v.writable)
  const entry=d.list
  const sys=entry && volumes.find(v=>v.kind==='system' && entry.path===v.browseRoot)
  const row=(name,path,mark)=>btn(icon(mark)+'<span>'+esc(name)+'</span>'+icon('arrow'),'storage-open','','folder-entry',`data-path="${esc(path)}"`)
  const choices=volumes.map(v=>row(v.kind==='system'?'系统盘 · 应用专属目录':v.browseRoot,v.browseRoot||v.mountPoint,v.kind==='system'?'server':'disk')).join('')
  const contents=entry?`<div class="picker-location"><button type="button" data-action="storage-open" data-path="${esc(entry.parent||'')}" aria-label="上一级目录">↑ 上一级</button><strong>${esc(entry.path)}</strong></div>
    <div class="folder-list">${(entry.dirs||[]).map(f=>row(f.name,f.path,'files')).join('')||`<p class="storage-note">${sys?'应用会使用各自的专属目录。':'此处没有可浏览的子文件夹。'}</p>`}</div>
    ${sys?'':'<form id="mkdir-form"><label for="new-folder">新建子文件夹</label><div><input id="new-folder" name="name" required maxlength="160" placeholder="文件夹名称" autocomplete="off"><button class="btn sm">创建</button></div><p class="form-error" role="alert" hidden></p></form>'}`:
    `<div class="folder-list">${choices||'<p>暂时没有可写的应用数据目录。</p>'}</div>`
  const note=d.purpose==='app'?'选择新位置会复制当前工作文件并保留原件。切回以前的位置会使用那里的文件。复制时会暂停运行中的应用，完成后恢复运行。':
    d.purpose==='default'?'今后安装的应用和新导入的安装包会使用所选位置。已有应用继续使用各自的目录。':'控制台将在所选位置创建本次安装的应用专属文件夹。'
  return `<div class="drawer-head"><h3 id="drawer-title">选择数据文件夹</h3>${btn('✕','storage-back','','ghost icon-only','aria-label="返回"')}</div>
    <div class="drawer-body folder-picker"><p>${note}</p>${contents}${d.error?`<p class="info-banner warn" role="alert">${esc(d.error)}</p>`:''}</div>
    <div class="drawer-foot">${btn('返回','storage-back')}${btn(d.purpose==='default'?'设为默认位置':d.purpose==='app'?'切换到此文件夹':'使用此文件夹','storage-choose','','primary',entry?'':'disabled')}</div>`
}

