import { address, btn, channelForOrigin, dateLabel, esc, icon, label } from './components.js'
import { finished } from './api.js'

const phases = [
  ['preflight','检查设备','monitor','检查可用空间、数据目录和设备支持的安装方式。'],
  ['download','下载校验','box','确认设备可以联网，或从应用商店导入该版本的官方离线包。'],
  ['start','启动应用','terminal','查看运行日志，检查所选目录可用，再重试此任务。'],
  ['route','开通入口','link','在「访问与转发」检查所选入口是否已开启，再运行连接检测。'],
]
const migrationPhases = [
  ['check','检查目录','disk','确认原工作区与所选数据盘均在线，并有权访问目标目录。'],
  ['copy','复制文件','files','检查目标盘的可用空间、权限，并暂停向原工作区写入文件。'],
  ['restore','恢复运行状态','terminal','打开应用管理查看运行日志，确认原工作区和目标盘均可访问。'],
  ['confirm','确认目录','check','在应用管理中核对当前工作区，再选择目标目录。'],
]
const states = {pending:'待开始',running:'进行中',succeeded:'已完成',failed:'失败',cancelled:'已取消',skipped:'无需执行'}
function stages(task) {
  const backwards = task.operation === 'uninstall' ? ['检查设备','检查范围','停止应用','撤销入口'] :
    task.operation === 'rollback' ? ['检查设备','检查旧版','启动应用','开通入口'] : []
  const workflow = task.operation==='migrate' ? migrationPhases : phases
  return workflow.map(([id,title,symbol,help],i) => {
    const actual = task.stages?.find(s=>s.id===id)
    return {id,title:backwards[i] || title,symbol,help,status:actual?.status || 'pending',detail:actual?.detail}
  })
}
function actions(task,app,state) {
  if (task.status==='failed') return btn('重试此任务','retry',task.id,'primary sm') + btn('取消任务','cancel-task',task.id,'sm')
  if (task.status!=='succeeded' || task.operation==='uninstall' || app?.status!=='running') return ''
  const channel=channelForOrigin(state.config,state.browserOrigin)
  if (!channel || !app.routing.enabledChannels[channel]) return btn('查看访问入口','manage-route',app.id,'sm')
  return `<a class="btn primary sm" href="${esc(address(app,state.config,channel))}" target="_blank" rel="noopener noreferrer">立即打开应用</a>`
}
function logs(task) {
  return `<details class="adv-accordion progress-log"><summary>查看技术日志</summary><pre class="terminal-log">${esc(task.logs?.join('\n') || '暂无日志')}</pre></details>`
}
function record(task,state,featured) {
  const app = state.apps.find(a=>a.id===task.appId)
  const name = app?.name || task.appId
  const title = label(task.operation) + ' · ' + name
  const controls = actions(task,app,state)
  const steps = stages(task)
  const failed = steps.find(s=>s.status==='failed') || steps.find(s=>s.id===task.stage)
  const message = task.message ? '<p class="task-message">'+esc(task.message)+'</p>' : ''
  const aid = task.status==='failed' && failed ? '<p class="task-aid">'+esc(failed.help)+'</p>' : ''
  const statuses = {queued:'等待开始',running:'进行中',cancelled:'已取消',succeeded:'已完成',failed:'失败'}
  if (!featured) return `<article class="progress-history" id="task-${esc(task.id)}"><div><b>${esc(title)}</b><small>${esc(dateLabel(task.createdAt))} · ${esc(statuses[task.status])}</small></div>${message}${aid}${controls?'<div class="btn-group">'+controls+'</div>':''}${logs(task)}</article>`
  const done = steps.filter(s=>s.status==='succeeded' || s.status==='skipped').length
  const progress = task.status==='succeeded'?100:done*25
  const migration = task.operation==='migrate'
  const indicator = migration ? done+'/'+steps.length : progress+'%'
  const live = !finished(task), tone = task.status==='failed'?'fail':task.status==='succeeded'?'done':live?'live':''
  const current = steps.find(s=>s.status==='running')
  const headline = task.status==='succeeded'?label(task.operation)+'完成':task.status==='failed'?(failed?.title || label(task.operation))+'失败':current?.title || statuses[task.status]
  return `<article class="progress-focus ${tone}" id="task-${esc(task.id)}"><div class="progress-hero">
    <div class="progress-orb" role="progressbar" aria-label="已结束阶段" aria-valuemin="0" aria-valuemax="${migration?steps.length:100}" aria-valuenow="${migration?done:progress}">
      <i aria-hidden="true"></i><svg aria-hidden="true" viewBox="0 0 92 92"><circle cx="46" cy="46" r="39"/><circle cx="46" cy="46" r="39" pathLength="100" stroke-dasharray="${progress} 100"/></svg><strong>${indicator}</strong></div>
    <h4>${esc(headline)} · ${esc(name)}</h4><p>${esc(current?.detail || ('已结束 '+done+' / '+steps.length+' 个阶段'))}</p>
    <div class="task-track" aria-hidden="true"><span style="width:${progress}%"></span></div></div>
    <ol class="task-pipeline">${steps.map(step=>`<li class="${esc(step.status)}">${icon(step.symbol)}<b>${esc(step.title)}</b><span>${esc(states[step.status] || '待开始')}</span></li>`).join('')}</ol>
    ${message}${aid}${controls?'<div class="task-actions">'+controls+'</div>':''}${logs(task)}</article>`
}
export function tasksView(state) {
  const requested=state.drawer?.id
  const requestedTask=requested && state.tasks?.find(t=>t.id===requested)
  if (requested && !requestedTask) return '<section class="view-empty" role="status"><h4>正在读取任务进度…</h4></section>'
  if (!state.tasks?.length) return '<section class="view-empty"><h4>暂无操作记录</h4><p>可在这里查看安装、升级、回退和迁移工作区的进度。</p><button class="btn" data-nav="library">浏览应用商店</button></section>'
  const selected=requestedTask || state.tasks.find(t=>!finished(t)) || state.tasks[0]
  const history=state.tasks.filter(t=>t!==selected)
  return record(selected,state,true) + (history.length ? '<h4>其他操作记录</h4>'+history.map(t=>record(t,state,false)).join('') : '')
}
