import { formatBytes } from './storage.js'
export { formatBytes }
export { icon, appIcon, installedIconName, storeIconName } from './icons.js'

const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => escapes[ch])
export const btn = (label, action, id = '', style = '', extras = '') =>
  `<button type="button" class="btn ${style}" data-action="${esc(action)}" data-id="${esc(id)}" ${extras}>${label}</button>`
export const pill = (label, style = 'off') => `<span class="pill ${style}"><i class="dot"></i>${esc(label)}</span>`
export const kv = (label, value) => `<div class="kv-box"><small>${esc(label)}</small><div>${esc(value)}</div></div>`
export const labels = { running: '运行中', stopped: '已停止', starting: '启动中', stopping: '停止中', crashed: '异常', unhealthy: '异常', unknown: '待检查', queued: '排队中', succeeded: '成功', failed: '失败', cancelled: '已取消', pending: '待开始', active: '进行中', done: '已完成', skipped: '已跳过', pass: '通过', fail: '失败', warn: '待确认', checking: '检查设备', downloading: '下载校验', routing: '检查入口', ready: '已就绪', install:'安装', upgrade:'升级', rollback:'回退', uninstall:'卸载', migrate:'迁移工作区' }
export const label = value => (Object.hasOwn(labels,value) ? labels[value] : value) ?? '待检查'
export const styleFor = value => ['running', 'pass', 'succeeded', 'done', 'ready'].includes(value) ? 'ok' : ['failed', 'fail', 'crashed', 'unhealthy'].includes(value) ? 'err' : ['pending','warn','starting','queued','downloading','checking','routing'].includes(value) ? 'warn' : 'off'
export const diagnostics = steps => `<div class="diag-list">${(steps ?? []).map(step => `<div class="diag-item"><div><b>${esc(step.label)}</b><small>${esc(step.detail)}</small></div>${pill(label(step.status), styleFor(step.status))}</div>`).join('')}</div>`
export const mountOf = app => (app.routing.mountPath || '').replace(/\/$/, '') + '/'
export function channelForOrigin(config, origin) {
  if (!origin) return undefined
  return ['lan', 'mobile'].find(channel => config?.channels?.[channel]?.origin === origin)
}
export function address(app, env, channel) {
  const url = new URL(env.channels[channel].origin)
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== env.channels[channel].origin) throw new Error('入口 Origin 无效')
  return url.origin + mountOf(app)
}
export function appOpenAddress(app, config, channel) {
  const path = app?.routing?.mountPath
  if (app?.status !== 'running' || !['lan', 'mobile'].includes(channel) || app.routing?.enabledChannels?.[channel] !== true ||
      typeof path !== 'string' || path !== path.trim() || !/^\/openclaw\/(?:apps\/[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?|dsh)\/?$/.test(path)) return null
  try { return address(app, config, channel) }
  catch { return null }
}
export const dateLabel = date => date && !Number.isNaN(Date.parse(date)) ? new Date(date).toLocaleString('zh-CN', {hour12:false}) : ''

function diskRow(label,disk,kind) {
  const valid = disk && Number.isFinite(disk.totalBytes) && disk.totalBytes > 0 &&
    Number.isFinite(disk.freeBytes) && disk.freeBytes >= 0 && disk.freeBytes <= disk.totalBytes
  const used = valid && Number.isFinite(disk.usedBytes) && disk.usedBytes >= 0 && disk.usedBytes <= disk.totalBytes ?
    disk.usedBytes : valid ? disk.totalBytes - disk.freeBytes : null
  const head = '<span class="disk-row-top"><span>' + label + '</span><b>' +
    (valid ? formatBytes(disk.freeBytes) : '—') + '</b></span>'
  const capacity = valid ? '<progress class="storage-bar" aria-label="' + label +
    '已用空间" max="' + disk.totalBytes + '" value="' + used + '"></progress>' +
    '<small class="disk-sub">可用 / 共 ' + formatBytes(disk.totalBytes) + '</small>' :
    '<small class="disk-sub">' + (disk?.unavailable ? '挂载无法读取' : disk ? '暂未取得容量' : '暂未识别') + '</small>'
  return '<span class="disk-row ' + kind + '">' + head + capacity + '</span>'
}

export function storageCard(disk,storage) {
  const volumes = storage?.volumes || []
  const data = volumes.find(v=>v.kind==='hdd' && v.isDefault) || volumes.find(v=>v.kind==='hdd' && v.writable) || volumes.find(v=>v.kind==='hdd')
  return diskRow('机械硬盘数据盘',data,'hdd') + diskRow('系统盘',volumes.find(v=>v.kind==='system') || disk,'system')
}
