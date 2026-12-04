import {closeSync,constants as F,fstatSync,openSync,realpathSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {grantMountIdentity,openRecordedWorkspace,pathAtFd} from './storage.mjs'

const dirFlags=F.O_DIRECTORY|F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK
const changed=()=>Object.assign(new Error('授权工作目录或所在磁盘已变更，请重新挂载原数据盘并核对目录'),{status:409,code:'VOLUME_UNAVAILABLE'})

function inspect(store,path,existing) {
  if (realpathSync(path)!==resolve(path)) throw changed()
  const mount=grantMountIdentity(store.root,path)
  if (existing && (existing.path!==path || existing.mount!==mount)) throw changed()
  const fd=openSync(path,dirFlags)
  try {
    const inode=String(fstatSync(fd,{bigint:true}).ino)
    if ((existing && existing.inode!==inode) || grantMountIdentity(store.root,path)!==mount ||
        realpathSync(path)!==resolve(path)) throw changed()
    return {fd,path,at:pathAtFd(fd,path),grant:{path,mount,inode},close:()=>closeSync(fd)}
  } catch(e) {closeSync(fd);throw e}
}

export function grantWorkspace(store,path) {
  const dir=inspect(store,path)
  try {return dir.grant} finally {dir.close()}
}

// A grant pins the mount and directory but never confers purge ownership.
export function pinRuntimeWorkspace(store,app) {
  const {workspaceDir,workspaceStorage,workspaceGrant}=app.runtime
  if (workspaceStorage) return openRecordedWorkspace(store,workspaceStorage,{enroll:true})
  if (workspaceDir===join(store.paths.apps,app.id,'workspace')) return null
  let dir
  try {
    dir=inspect(store,workspaceDir,workspaceGrant)
    if (!workspaceGrant) {
      const saved=store.apps().find(a=>a.id===app.id)
      if (saved?.managementMode==='managed' && saved.runtime.workspaceDir===workspaceDir && !saved.runtime.workspaceStorage) {
        store.update(({apps})=>{
          const current=apps.find(a=>a.id===app.id)
          if (current?.createdAt===saved.createdAt && current.runtime.workspaceDir===workspaceDir && !current.runtime.workspaceStorage)
            current.runtime.workspaceGrant=dir.grant
        })
      }
      app.runtime.workspaceGrant=dir.grant
    }
    return dir
  } catch(e) {
    dir?.close()
    throw e.status ? e : changed()
  }
}

export function enrollExistingGrants(store) {
  for (const app of store.apps()) {
    if (app.managementMode!=='managed' || !app.runtime?.workspaceDir || app.runtime.workspaceStorage ||
        app.runtime.workspaceGrant || app.runtime.workspaceDir===join(store.paths.apps,app.id,'workspace')) continue
    // A missing legacy mount stays unregistered. A start or switch will then
    // report the error; other applications continue recovering independently.
    try {pinRuntimeWorkspace(store,app)?.close()} catch {}
  }
}
