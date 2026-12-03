import { finished } from './api.js'

const statuses = {queued:'等待开始',running:'进行中',cancelling:'正在取消',succeeded:'已完成',failed:'失败',cancelled:'已取消'}
export const taskStatusLabel = status => Object.hasOwn(statuses,status) ? statuses[status] : '待检查'

export function taskSummary(tasks) {
  const active = tasks.filter(task=>!finished(task))
  if (active.length > 1) return {text:active.length+' 项处理中',style:'running'}
  if (active.length) {
    const verbs = {install:'安装中…',upgrade:'升级中…',rollback:'回退中…',uninstall:'卸载中…',migrate:'迁移中…'}
    const task = active[0]
    return {text:task.status === 'running' ? verbs[task.operation] || '处理中…' : taskStatusLabel(task.status),style:'running'}
  }
  const failed = tasks.filter(task=>task.status==='failed').length
  return failed ? {text:failed+' 项失败',style:'failed'} : {text:'安装进度',style:''}
}
