import {
  closeSync, constants as F, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync,
  renameSync, rmdirSync, unlinkSync,
} from 'node:fs'
import {open} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {basename,dirname,join,resolve} from 'node:path'
import {cleanCopyStage, dataSelection, openVolumeDir, openRecordedWorkspace, pathAtFd, prepareWorkspace, recordCopiedWorkspace, sameMount, writeWorkspaceMarker} from './storage.mjs'
import {privateDirectory} from './paths.mjs'
import {readJson,writeJson} from './atomic-fs.mjs'
import {pinRuntimeWorkspace} from './granted-workspace.mjs'

const dirFlags=F.O_RDONLY | F.O_DIRECTORY | F.O_NOFOLLOW | F.O_NONBLOCK
const fail=(message,code='WORKSPACE_COPY_FAILED')=>Object.assign(new Error(message),{status:409,code})
const inside=(parent,path)=>path===parent || path.startsWith(parent+'/')

function directDir(path) {
  if (realpathSync(path)!==resolve(path)) throw fail('工作区包含符号链接，请选择实际目录')
  const fd=openSync(path,dirFlags)
  return {fd,path,at:pathAtFd(fd,path),close:()=>closeSync(fd)}
}
async function copyContents(source,target,buffer,signal) {
  const entries=readdirSync(source.at,{withFileTypes:true})
  const beforeDir=fstatSync(source.fd,{bigint:true})
  for (const item of entries) {
    if (item.name===source.marker) continue
    signal?.throwIfAborted()
    const from=join(source.at,item.name),to=join(target.at,item.name)
    if (item.isDirectory()) {
      const fd=openSync(from,dirFlags)
      try {
        if (!sameMount(fd,source.fd)) throw fail('工作区内含有其他挂载卷，请先移出后重试')
        mkdirSync(to,{mode:0o700})
        const out=openSync(to,dirFlags)
        try {
          if (!sameMount(out,target.fd)) throw fail('目标工作区发生变化')
          const sourcePath=join(source.path,item.name),targetPath=join(target.path,item.name)
          await copyContents({fd,path:sourcePath,at:pathAtFd(fd,sourcePath)},
            {fd:out,path:targetPath,at:pathAtFd(out,targetPath)},buffer,signal)
        } finally {closeSync(out)}
      } finally {closeSync(fd)}
      continue
    }
    if (!item.isFile()) throw fail('工作区含有符号链接或特殊文件，请先移出后重试')
    const handle=await open(from,F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK)
    try {
      const before=await handle.stat({bigint:true})
      if (!before.isFile() || !sameMount(handle.fd,source.fd)) throw fail('工作区文件已发生变化，请重试')
      const output=await open(to,F.O_WRONLY|F.O_NOFOLLOW|F.O_CREAT|F.O_EXCL,Number(before.mode & 0o777n))
      try {
        let size=0n
        for (;;) {
          signal?.throwIfAborted()
          const {bytesRead}=await handle.read(buffer,0,buffer.length,null)
          if (!bytesRead) break
          size+=BigInt(bytesRead)
          if (size>before.size) throw fail('复制期间有文件继续写入，请停止写入后再试')
          await output.writeFile(buffer.subarray(0,bytesRead))
        }
        const after=await handle.stat({bigint:true})
        if (size!==before.size || after.mtimeNs!==before.mtimeNs || after.ctimeNs!==before.ctimeNs ||
            lstatSync(from,{bigint:true}).ino!==before.ino)
          throw fail('复制期间有文件发生变化，请停止写入后再试')
        await output.sync()
      } finally {await output.close()}
    } finally {await handle.close()}
  }
  const afterDir=fstatSync(source.fd,{bigint:true})
  if (afterDir.mtimeNs!==beforeDir.mtimeNs || afterDir.ctimeNs!==beforeDir.ctimeNs ||
      JSON.stringify(readdirSync(source.at).sort())!==JSON.stringify(entries.map(item=>item.name).sort()))
    throw fail('复制期间文件夹内容发生变化，请停止写入后重试')
}

export function recoverWorkspaceCopies(store,id) {
  const appDir=join(store.paths.apps,id)
  for (const file of readdirSync(appDir).filter(name=>/^\.copy-[0-9a-f-]{36}\.json$/.test(name))) {
    const receipt=join(appDir,file), data=readJson(receipt)
    if (data.stage!=='.nas-workspace-'+file.slice(6,-5)) throw fail('目录复制恢复记录无效')
    let parent
    try {
      if (data.volumeId==='system' && data.parent!==appDir) throw fail('私有数据复制路径无效')
      parent=data.volumeId==='system' ? directDir(appDir) : openVolumeDir(store.root,data.parent,{volumeId:data.volumeId})
      const path=join(parent.at,data.stage)
      if (lstatSync(path,{throwIfNoEntry:false})) {
        const fd=openSync(path,dirFlags)
        try {
          if (!sameMount(fd,parent.fd) || String(fstatSync(fd,{bigint:true}).ino)!==data.inode) throw fail('临时复制目录已被替换')
          cleanCopyStage(fd,join(parent.path,data.stage))
          if (String(lstatSync(path,{bigint:true}).ino)!==data.inode) throw fail('临时复制目录已被替换')
          rmdirSync(path)
        } finally {closeSync(fd)}
      }
      unlinkSync(receipt)
    } catch {
      // A disconnected disk or a changed inode must be left for a later
      // recovery. It does not prevent the original workspace from starting.
    } finally {parent?.close()}
  }
}

// Publish a complete copy with a single rename. A partially copied directory
// can never be used to start the application or overwrite a previous workspace.
async function copyIntoEmpty(store,app,target,context) {
  const signal=context?.signal
  signal?.throwIfAborted()
  const src=pinRuntimeWorkspace(store,app) ?? directDir(app.runtime.workspaceDir)
  try {
    const receipt=join(store.paths.apps,app.id,'.used-workspaces.json')
    let used=[]
    try {used=readJson(receipt)} catch(e) {if (e.code!=='ENOENT') throw e}
    const identity=dir=>[dir.path,String(fstatSync(dir.fd,{bigint:true}).ino),dir.volume?.id || null,dir.marker || null]
    const eq=(a,b)=>a[0]===b[0] && a[2]===b[2] && (a[1]===b[1] || (a[3] && a[3]===b[3]))
    const current=identity(src)
    if (!used.some(v=>eq(v,current) && v[3]===current[3])) {used.push(current);writeJson(receipt,used)}
    const dest=target.workspaceStorage ? openRecordedWorkspace(store,target.workspaceStorage) : directDir(target.workspaceDir)
    try {
      if (readdirSync(dest.at).some(name=>name!==dest.marker)) {
        if (used.some(v=>eq(v,identity(dest)))) {
          context?.beginCommit?.()
          return 'restored'
        }
        throw fail('这个非空目标尚未成功启用。请另选空文件夹，或先移出其中的文件再重试，原工作区仍保留','WORKSPACE_TARGET_CONFLICT')
      }
      if (inside(src.path,dest.path) || inside(dest.path,src.path)) throw fail('新旧工作目录不能互相包含')
      const parent=target.workspaceStorage ? openVolumeDir(store.root,dirname(dest.path),{volumeId:target.workspaceStorage.volumeId}) : directDir(dirname(dest.path))
      try {
        const nonce=randomUUID(), stageName='.nas-workspace-'+nonce, stage=join(parent.at,stageName)
        const receipt=join(store.paths.apps,app.id,'.copy-'+nonce+'.json')
        const to=join(parent.at,basename(dest.path))
        mkdirSync(stage,{mode:0o700})
        const stageFd=openSync(stage,dirFlags)
        let published=false, recorded=false, markerRemoved=false
        try {
          const stagePath=join(parent.path,stageName)
          const ino=String(fstatSync(stageFd,{bigint:true}).ino)
          writeJson(receipt,{stage:stageName,parent:parent.path,volumeId:target.workspaceStorage?.volumeId || 'system',inode:ino})
          recorded=true
          const staged={fd:stageFd,path:stagePath,at:pathAtFd(stageFd,stagePath)}
          await copyContents(src,staged,Buffer.allocUnsafe(256*1024),signal)
          const live=lstatSync(to,{bigint:true})
          if (!live.isDirectory() || live.ino!==fstatSync(dest.fd,{bigint:true}).ino) throw fail('目标目录已发生变化，请重新选择')
          signal?.throwIfAborted()
          context?.beginCommit?.()
          if (dest.marker) writeWorkspaceMarker(staged,dest.marker)
          recordCopiedWorkspace(store,target.workspaceStorage,ino,true)
          if (dest.marker) {
            unlinkSync(join(dest.at,dest.marker))
            markerRemoved=true
          }
          renameSync(stage,to)
          published=true
          recordCopiedWorkspace(store,target.workspaceStorage,ino,false)
          return 'copied'
        } finally {
          try {
            if (markerRemoved && !published) writeWorkspaceMarker(dest,dest.marker)
            if (!published) {cleanCopyStage(stageFd,join(parent.path,stageName)); rmdirSync(stage)}
            if (recorded) unlinkSync(receipt)
          }
          finally {closeSync(stageFd)}
        }
      } finally {parent.close()}
    } finally {dest.close()}
  } finally {src.close()}
}

export async function switchWorkspace(store,supervisor,template,app,dataRoot,confirmRestart,stage=()=>{},expectedVolumeId,context) {
  const signal=context?.signal
  await stage('check','核对工作目录和所选数据盘')
  signal?.throwIfAborted()
  recoverWorkspaceCopies(store,app.id)
  const running=app.desiredState==='running'
  const selection=dataSelection(store,dataRoot,expectedVolumeId)
  if (selection.path===app.runtime.workspaceStorage?.dataRoot || (selection.volume.kind==='system' &&
      app.runtime.workspaceDir===join(store.paths.apps,app.id,'workspace'))) {
    await stage('confirm','已在所选目录，无需再次复制')
    signal?.throwIfAborted()
    return {app,operation:'unchanged'}
  }
  if (running && !confirmRestart) throw fail('切换文件夹需要暂时停止并重新启动应用，请确认后继续','RESTART_REQUIRED')
  if (inside(app.runtime.workspaceDir,selection.path)) throw fail('请选择原工作区以外的父目录')
  privateDirectory(join(store.paths.apps,app.id))
  const target={...prepareWorkspace(store,template,app.id,selection),workspaceGrant:null}
  const next={...app,runtime:{...app.runtime,...target}}
  if (running) {
    context?.beginCommit?.()
    await supervisor.stop(app.id)
  }
  try {
    await stage('copy','正在复制工作区文件或恢复已使用的目录')
    const operation=await copyIntoEmpty(store,app,target,running ? undefined : context)
    await stage('restore',running ? '正在新目录中重新启动应用' : '保留应用原有的停止状态')
    if (running) await supervisor.start(next)
    await stage('confirm','正在保存应用数据位置')
    store.update(({apps})=>{
      const current=apps.find(a=>a.id===app.id)
      if (current?.createdAt!==app.createdAt || current.runtime.workspaceDir!==app.runtime.workspaceDir) throw fail('应用已发生变化，请刷新后重试')
      Object.assign(current.runtime,target)
      current.updatedAt=new Date().toISOString()
    })
    return {app:store.apps().find(a=>a.id===app.id),operation}
  } catch(cause) {
    if (running) {
      await supervisor.stop(app.id)
      try {await supervisor.start(app)}
      catch {throw fail('切换失败，旧目录仍保留；请核对旧数据盘后重新启动应用','WORKSPACE_RESTORE_FAILED')}
    }
    if (cause.status || (signal?.aborted && cause===signal.reason)) throw cause
    throw fail(cause.code==='ENOSPC' || cause.code==='EDQUOT' ? '目标盘空间不足，原工作区已保留' :
      '无法完整复制或启动新工作区，原目录已保留。请检查可用空间、文件权限和数据盘后重试')
  }
}
