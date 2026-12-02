import { finished } from './api.js'

export function taskSummary(tasks) {
  const active = tasks.filter(task=>!finished(task))
  if (active.length) {
    const verbs = {install:'安装中…',upgrade:'升级中…',rollback:'回退中…',uninstall:'卸载中…',migrate:'迁移中…'}
    return {text:verbs[active[0].operation] || '处理中…',style:'running'}
  }
  const failed = tasks.filter(task=>task.status==='failed').length
  return failed ? {text:failed+' 项失败',style:'failed'} : {text:'安装进度',style:''}
}
