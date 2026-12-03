import { appOpenAddress, btn, channelForOrigin, esc, label } from './components.js'
import { finished } from './api.js'

export function storeInstances(id, state) {
  const channel = channelForOrigin(state.config, state.browserOrigin)
  return (state.apps || []).filter(app => app.templateId === id || (app.id === id && (
    app.templateId === 'custom' && app.managementMode === 'relay-only' ||
    !app.templateId && app.managementMode === 'external-readonly'
  ))).map(app => ({ app, url:appOpenAddress(app,state.config,channel) })).sort((a,b) =>
    Number(Boolean(b.url)) - Number(Boolean(a.url)) ||
    Number(b.app.status === 'running') - Number(a.app.status === 'running') ||
    Number(b.app.id === id) - Number(a.app.id === id) || a.app.id.localeCompare(b.app.id, 'en'))
}

export function storeManageAction(app) {
  return app.status === 'running' ? 'manage-route' : 'lifecycle'
}

export function storeInstanceStatus({app, url}) {
  return app.status === 'running' && !url ? '当前入口不可用' : label(app.status)
}

export function storeUpdateState(app, tasks) {
  if (app.managementMode !== 'managed') return null
  const version = app.currentVersion && app.storeUpdate?.version
  const task = tasks?.find(task => task.appId === app.id && !finished(task))
  return version || task?.operation === 'upgrade' ? { version, task } : null
}

export function storeTaskStatus(task) {
  if (task.status === 'cancelling') return '正在取消'
  return task.operation === 'upgrade' ? '正在更新' : '操作进行中'
}

export function storeUpdateButton(app, update, style = 'sm') {
  return update.task ? btn('查看进度','tasks',update.task.id,style,'aria-haspopup="dialog"')
    : btn('更新','store-upgrade',app.id,style,'aria-haspopup="dialog"')
}

export function storeOpenLink(url, style) {
  return `<a class="${style}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">打开</a>`
}
