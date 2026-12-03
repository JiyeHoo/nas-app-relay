import { appOpenAddress, btn, channelForOrigin, dateLabel, esc, formatBytes, icon, label } from './components.js'
import { finished } from './api.js'
import { taskStatusLabel } from './task-summary.js'

const installStages = [
  ['preflight','检查设备','检查可用空间、数据目录和设备支持的安装方式。'],
  ['download','下载校验','确认 NAS 可以联网，或在应用商店导入这个版本的离线安装包。'],
  ['start','启动应用','检查数据目录是否可用，并在应用管理中查看运行日志。'],
  ['route','开通入口','在访问设置核对所选渠道，再运行连接检测。'],
]
const migrationStages = [
  ['check','检查目录','确认原目录和目标数据盘均可访问。'],
  ['copy','复制文件','检查目标盘剩余空间和权限，并暂停向原目录写入文件。'],
  ['restore','恢复运行状态','检查工作区是否可用，并在应用管理中查看运行日志。'],
  ['confirm','确认目录','在应用管理中核对当前工作区和目标目录。'],
]
const changedStages = {
  uninstall:['检查设备','检查卸载范围','停止应用','撤销入口'],
  rollback:['检查设备','检查保留版本','启动应用','开通入口'],
}
const stepStatus = {pending:'待开始',running:'进行中',succeeded:'已完成',failed:'失败',cancelled:'已取消',skipped:'已跳过'}
const downloadPhases = {download:'正在下载安装包',verify:'正在校验安装包',prepare:'正在准备安装文件'}

function stages(task) {
  const workflow = task.operation === 'migrate' ? migrationStages : installStages
  return workflow.map(([id,title,help],index) => {
    const actual = task.stages?.find(step => step.id === id)
    return {...actual, id, title:changedStages[task.operation]?.[index] || title, help, status:actual?.status || 'pending'}
  })
}

function displayName(task,state) {
  return state.apps.find(app => app.id === task.appId)?.name ||
    state.templates?.find(template => template.id === task.appId)?.name || task.appId
}

function actions(task,app,state) {
  if (task.status === 'failed') return btn('重试此任务','retry',task.id,'primary') + btn('取消任务','cancel-task',task.id,'ghost')
  if (!finished(task)) {
    return task.status !== 'cancelling' && task.cancellable === true ? btn('取消任务','cancel-task',task.id) : ''
  }
  const home = '<button type="button" class="btn" data-nav="apps">返回我的应用</button>'
  if (!app || (task.status === 'succeeded' && task.operation === 'uninstall')) return home
  if (app.status !== 'running') return btn('查看应用','lifecycle',app.id)
  const channel = state.config && channelForOrigin(state.config,state.browserOrigin)
  const url = channel && appOpenAddress(app,state.config,channel)
  if (!url) return btn('查看访问入口','manage-route',app.id)
  return `<a class="btn primary" href="${esc(url)}" target="_blank" rel="noopener noreferrer">立即打开应用</a>`
}

function toneOf(task) {
  return task.status === 'succeeded' ? 'done' : task.status === 'failed' ? 'fail' : finished(task) ? 'cancelled' : 'live'
}

function resultTitle(task) {
  const operation = label(task.operation)
  switch (task.status) {
    case 'succeeded': return operation + '完成'
    case 'failed': return operation + '失败'
    case 'cancelled': return operation + '已取消'
    case 'cancelling': return '正在取消' + operation
    case 'queued': return '等待' + operation
    default: return '正在' + operation
  }
}

function stageDetails(task,steps,failed,brief) {
  const context = task.message && task.message !== brief ? `<p class="task-detail-message">${esc(task.message)}</p>` : ''
  const guidance = failed?.help && failed.help !== brief ? `<p class="task-detail-guidance">${esc(failed.help)}</p>` : ''
  const pipeline = steps.map(step => `<li class="${esc(step.status)}"${step.status === 'running' ? ' aria-current="step"' : ''}>
    <div><b>${esc(step.title)}</b>${step.detail ? `<p>${esc(step.detail)}</p>` : ''}</div>
    <small>${esc(stepStatus[step.status] || stepStatus.pending)}</small></li>`).join('')
  return `<details class="adv-accordion task-details" data-task-details="${esc(task.id)}" data-task-attempt="${esc(task.attempts ?? 0)}"><summary>操作详情</summary>
    ${context}${guidance}<ol class="task-pipeline">${pipeline}</ol>
    <section class="task-log"><h5>执行日志</h5><pre class="terminal-log" tabindex="0">${esc(task.logs?.join('\n') || '暂无日志')}</pre></section>
  </details>`
}

function shortFailure(task,failed) {
  const line = task.message?.trim().split(/\r?\n/,1)[0]
  if (!line) return failed?.help || '展开操作详情查看执行记录。'
  return line.length <= 160 ? line : line.slice(0,159) + '…'
}

const shortAmount = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:1})
function downloadSize(bytes) {
  if (bytes < 1000) return bytes + ' B'
  if (bytes < 1e6) return shortAmount.format(bytes / 1000) + ' KB'
  return formatBytes(bytes)
}

function downloadProgress({receivedBytes,totalBytes,bytesPerSecond}) {
  const hasCount = Number.isSafeInteger(receivedBytes) && receivedBytes >= 0
  const hasTotal = Number.isSafeInteger(totalBytes) && totalBytes > 0 && (!hasCount || receivedBytes <= totalBytes)
  const speed = Number.isFinite(bytesPerSecond) && bytesPerSecond >= 0 ? downloadSize(Math.round(bytesPerSecond)) + '/s' : ''
  const speedLabel = speed ? '<small class="task-download-speed">'+esc(speed)+'</small>' : ''
  const speedText = speed ? '，'+speed : ''
  if (hasCount && hasTotal) {
    const percent = receivedBytes === totalBytes ? 100 : Math.min(99, Math.floor(100 * receivedBytes / totalBytes))
    const size = downloadSize(receivedBytes) + ' / ' + downloadSize(totalBytes)
    return `<div class="task-download-meta"><small>${esc(size)}</small>${speedLabel}<strong>${percent}%</strong></div>
    <div class="task-track" role="progressbar" aria-label="下载进度" aria-valuemin="0" aria-valuemax="${totalBytes}" aria-valuenow="${receivedBytes}" aria-valuetext="${esc(size+speedText)}，${percent}%"><span style="width:${percent}%"></span></div>`
  }
  const detail = hasCount ? '已下载 ' + downloadSize(receivedBytes) + ' · 总大小未知'
    : hasTotal ? '等待接收文件 · ' + downloadSize(totalBytes) : '等待接收文件'
  return `<div class="task-download-meta"><small>${esc(detail)}</small>${speedLabel}</div>
  <div class="task-track indeterminate" role="progressbar" aria-label="下载进度" aria-valuetext="${esc(detail+speedText)}"></div>`
}

function liveProgress(task,steps) {
  const complete = steps.filter(step => ['succeeded','skipped'].includes(step.status)).length
  const current = steps.find(step => step.status === 'running')
  const percent = Math.floor(complete / steps.length * 100)
  const progress = current?.id === 'download' ? task.progress : null
  const stageTitle = progress && Object.hasOwn(downloadPhases,progress.kind) ? downloadPhases[progress.kind] : current?.title || taskStatusLabel(task.status)
  const track = progress?.kind === 'download' ? downloadProgress(progress)
    : `<div class="task-track" role="progressbar" aria-label="已结束阶段" aria-valuemin="0" aria-valuemax="${steps.length}" aria-valuenow="${complete}"><span style="width:${percent}%"></span></div>`
  return `<div class="task-live-progress">
    <div class="task-live-stage"><b>${esc(stageTitle)}</b><small>已结束 <strong>${complete}/${steps.length}</strong> 阶段</small></div>
    ${!progress && current?.detail ? `<p>${esc(current.detail)}</p>` : ''}
    ${track}
  </div>`
}

function result(task,state) {
  const app = state.apps.find(item => item.id === task.appId)
  const steps = stages(task)
  const failed = task.status === 'failed' && (steps.find(step => step.status === 'failed') || steps.find(step => step.id === task.stage))
  const brief = task.status === 'failed' ? shortFailure(task,failed) : ''
  const controls = actions(task,app,state)
  return `<article class="progress-focus ${toneOf(task)}" id="task-${esc(task.id)}"><div class="task-result">
    <header class="task-result-header"><div><h4 data-task-result-title tabindex="-1">${esc(resultTitle(task))}</h4>
    <p>${esc(displayName(task,state))}${task.status === 'cancelled' && app?.currentVersion ? ' · 当前版本 v'+esc(app.currentVersion) : ''}</p></div>${controls ? `<div class="task-actions">${controls}</div>` : ''}</header>
    ${brief ? `<p class="task-result-cause">${esc(brief)}</p>` : ''}
    ${task.status === 'cancelling' ? '<p class="task-cancelling" role="status">正在停止操作并清理临时文件。</p>'
      : !finished(task) ? liveProgress(task,steps) : ''}</div>
    ${stageDetails(task,steps,failed,brief)}</article>`
}

function historyList(tasks,state) {
  const rows = tasks.map(task => {
    const name = displayName(task,state), date = dateLabel(task.createdAt)
    return `<li><button type="button" class="task-history-row" data-action="select-task" data-id="${esc(task.id)}">
      <span><b>${esc(label(task.operation))} · ${esc(name)}</b>${date ? `<time datetime="${esc(task.createdAt)}">${esc(date)}</time>` : ''}</span>
      <span class="task-history-status ${toneOf(task)}">${esc(taskStatusLabel(task.status))}</span>${icon('arrow')}
    </button></li>`
  }).join('')
  return `<ul class="task-history">${rows}</ul>`
}

export function tasksView(state) {
  const requested = state.drawer?.id
  if (requested) {
    const task = state.tasks?.find(item => item.id === requested)
    return task ? result(task,state) : '<section class="view-empty" role="status"><h4>正在读取任务进度…</h4></section>'
  }
  if (!state.tasks?.length) return '<section class="view-empty"><h4>暂无操作记录</h4><p>可在这里查看安装、升级、回退和迁移工作区的进度。</p><button class="btn" data-nav="library">浏览应用商店</button></section>'
  return historyList(state.tasks,state)
}
