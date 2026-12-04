import {
  accessSync, closeSync, constants as F, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, rmdirSync, statfsSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import {createHash, randomUUID} from 'node:crypto'
import {basename, dirname, isAbsolute, join, relative, resolve} from 'node:path'
import {readJson, writeJson} from './atomic-fs.mjs'
import {privateDirectory, validId} from './paths.mjs'

const flags = F.O_RDONLY | F.O_DIRECTORY | F.O_NOFOLLOW | F.O_NONBLOCK
const error = (code,message,status = 400) => Object.assign(new Error(message),{code,status})
const unavailable = () => error('VOLUME_UNAVAILABLE','所选数据盘不在线或已变更，请重新挂载或选择其他位置',409)
const denied = () => error('INVALID_STORAGE_PATH','请选择已挂载数据盘内的实际文件夹')
const within = (parent,path) => path === parent || (parent === '/' ? path.startsWith('/') : path.startsWith(parent + '/'))
const ignored = /^(?:proc|sysfs|tmpfs|devtmpfs|devpts|cgroup2?|overlay|mqueue|debugfs|tracefs|squashfs|securityfs|pstore|ramfs|autofs|nsfs|fusectl|configfs|bpf)$/
const reserved = /^\/(?:etc|boot|dev|sys|proc|run|usr|bin|sbin|lib\d*)(?:\/|$)/
const common = /^\/(?:mnt|volume\d*|data\d*|hdd\d*|storage|shares?|media)(?:\/|$)/
const clawWorkspace = /\/\.openclaw\/workspace(?:\/|$)/
const privateTrees = /\/(?:\.config|\.ssh|\.gnupg|\.codex|\.openclaw(?!\/workspace(?:\/|$)))(?:\/|$)/
const systemBase = root => join(root,'apps')

function safePath(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.length > 4096 ||
      /[\x00-\x1f]/.test(path) || path.split('/').some(part => part === '..' || part === '.')) throw denied()
  return resolve(path)
}

function nameOf(name) {
  if (typeof name !== 'string' || !name.trim() || /^[.]/.test(name) || name === '_cache' ||
      /[\/\\\x00-\x1f]/.test(name) || Buffer.byteLength(name) > 180) throw error('INVALID_FOLDER_NAME','请输入有效的文件夹名称')
  return name
}

function protectWorkspaces(store,path) {
  for (const dir of readdirSync(store.paths.apps,{withFileTypes:true})) {
    if (!dir.isDirectory() || !validId(dir.name)) continue
    const owned=locations(join(store.paths.apps,dir.name,'.workspace-locations.json'))
    if (owned.some(item=>within(item.path,path))) throw error('WORKSPACE_AS_ROOT','请在现有应用工作区之外选择数据根目录')
  }
}

function readMounts() {
  const mock = process.env.NAS_RELAY_MOCK_MOUNTS
  const text = mock && (mock.includes('\n') || !isAbsolute(mock)) ? mock :
    readFileSync(mock || '/proc/mounts','utf8')
  return text.split('\n').filter(Boolean).map(line => {
    const [device,point,fs,options] = line.trim().split(/\s+/)
    const decode = value => (value || '').replace(/\\([0-7]{3})/g,(_,oct) => String.fromCharCode(parseInt(oct,8)))
    return {device:decode(device),point:decode(point),fs,options:options?.split(',') || []}
  }).filter(entry => isAbsolute(entry.point))
}

function disk(path) {
  const f = statfsSync(path)
  return {totalBytes:f.blocks*f.bsize, freeBytes:f.bavail*f.bsize, usedBytes:(f.blocks-f.bfree)*f.bsize}
}
function writable(path) {
  try { accessSync(path,F.R_OK | F.W_OK | F.X_OK); return true } catch { return false }
}
const idOf = value => createHash('sha256').update(value).digest('hex').slice(0,24)

export function grantMountIdentity(root,path) {
  path=safePath(path)
  if (within(root,path) || within(path,root) || reserved.test(path) || privateTrees.test(path)) throw denied()
  let mounts=[]
  try {mounts=readMounts()} catch(e) {if (e.code!=='ENOENT') throw e}
  const nearest=dir=>mounts.filter(m=>within(m.point,dir)).sort((a,b)=>b.point.length-a.point.length)[0]
  const at=nearest(path),system=nearest(root)
  const expectedData=common.test(path) || clawWorkspace.test(path) ||
    (process.env.NAS_RELAY_DATA_MOUNTS || '').split(',').some(p=>p.trim() && within(p.trim(),path))
  if (expectedData && (!at || at.point==='/' || at.point===system?.point || at.device===system?.device)) throw unavailable()
  return idOf(JSON.stringify([at?.device,at?.fs,at?.point || '/',String(statSync(path,{bigint:true}).dev)]))
}

export function discoverVolumes(root,{forPath} = {}) {
  let records = []
  try { records = readMounts() } catch (e) { if (process.platform === 'linux' && e.code !== 'ENOENT') throw e }
  const mountAt = path => records.filter(r => within(r.point,path)).sort((a,b) => b.point.length-a.point.length)[0]
  const sys = mountAt(root)
  const volumes = [{id:'system',kind:'system',label:'系统盘 / eMMC',mountPoint:sys?.point || '/',
    browseRoot:systemBase(root),writable:writable(root),...disk(root)}]
  const seen = new Set()
  const declared = (process.env.NAS_RELAY_DATA_MOUNTS || '').split(',').map(p=>p.trim()).filter(Boolean)
  for (const point of [...declared,...records.map(r=>r.point)]) {
    if (forPath && !within(point,forPath)) continue
    if (!isAbsolute(point) || point === '/' || seen.has(point) || reserved.test(point) || privateTrees.test(point) || within(point,root) || within(root,point)) continue
    const m = mountAt(point)
    if (!m || m.point === '/' || m.point === sys?.point || ignored.test(m.fs)) continue
    const explicit = declared.includes(point)
    if (!explicit && m.device === sys?.device) continue
    const volume = {id:idOf(JSON.stringify([m.device,m.fs,m.point,point])),kind:'hdd',label:basename(point),
      mountPoint:point,browseRoot:point,filesystem:m.fs}
    try {
      if (realpathSync(point) !== point || !lstatSync(point).isDirectory()) continue
      if (!explicit && !process.env.NAS_RELAY_MOCK_MOUNTS && statSync(point).dev===statSync(root).dev) continue
      const stats = disk(point)
      if (!common.test(point) && !explicit && stats.totalBytes < 32e9) continue
      volumes.push({...volume,writable:!m.options.includes('ro') && writable(point),...stats})
    } catch (e) {
      // After a NAS restart, a dead FUSE mount can still appear in /proc/mounts.
      if (!['ENOTCONN','ESTALE','EIO'].includes(e.code) ||
          !(explicit || common.test(point) || clawWorkspace.test(point))) continue
      volumes.push({...volume,writable:false,unavailable:true,totalBytes:null,freeBytes:null,usedBytes:null})
    }
    seen.add(point)
  }
  return volumes
}

function recommended(root, volumes) {
  const hdd = volumes.filter(v=>v.kind==='hdd' && v.writable)
    .sort((a,b)=>b.totalBytes-a.totalBytes || a.mountPoint.length-b.mountPoint.length)[0]
  return hdd ? {defaultVolumeId:hdd.id,defaultDataRoot:join(hdd.mountPoint,'NAS应用数据')} :
    {defaultVolumeId:'system',defaultDataRoot:systemBase(root)}
}

export function storageStatus(store,volumes = discoverVolumes(store.root)) {
  let selected = store.config().storage
  if (!selected?.defaultDataRoot) {
    selected = recommended(store.root,volumes)
    if (selected.defaultVolumeId !== 'system') {
      selected = store.update(({config}) => config.storage?.defaultDataRoot ? config.storage : (config.storage=selected))
    }
  }
  const active = volumes.find(v=>v.id===selected.defaultVolumeId)
  return {...selected,defaultAvailable:!!active?.writable,volumes:volumes.map(v=>({...v,isDefault:v.id===selected.defaultVolumeId}))}
}

function volumeFor(volumes,root,path,expected) {
  const volume = path === systemBase(root) ? volumes.find(v=>v.kind==='system') :
    volumes.filter(v=>v.kind==='hdd' && within(v.browseRoot,path)).sort((a,b)=>b.browseRoot.length-a.browseRoot.length)[0]
  if (!volume || !volume.writable || (expected && expected !== volume.id)) {
    if (expected || volume?.unavailable) throw unavailable()
    throw denied()
  }
  return volume
}

export function pathAtFd(fd, path) { return process.platform === 'linux' ? '/proc/self/fd/'+fd : path }
function mountId(fd) {
  if (process.platform !== 'linux') return null
  return readFileSync('/proc/self/fdinfo/'+fd,'utf8').match(/^mnt_id:\s*(\d+)$/m)?.[1]
}
export function sameMount(a,b) { return fstatSync(a).dev===fstatSync(b).dev && mountId(a)===mountId(b) }

// Every child lookup is relative to a live directory descriptor. On Linux an
// unmount or rename cannot redirect mkdir, unlink, or a child process cwd.
export function openVolumeDir(root,path,{volumeId,create = false} = {}) {
  path = safePath(path)
  const volume = volumeFor(discoverVolumes(root,{forPath:path}),root,path,volumeId)
  const base = volume.browseRoot
  let current = base, fd
  try {fd=openSync(base,flags)} catch {throw unavailable()}
  try {
    const first = fstatSync(fd)
    const mounted = mountId(fd)
    const live = volumeFor(discoverVolumes(root,{forPath:path}),root,path,volume.id)
    const again = statSync(live.browseRoot)
    if (first.dev!==again.dev || first.ino!==again.ino || realpathSync(base)!==base) throw unavailable()
    for (const part of relative(base,path).split('/').filter(Boolean)) {
      if (part.startsWith('.') || part==='_cache') throw denied()
      const child = join(pathAtFd(fd,current),part)
      if (create) { try { mkdirSync(child,{mode:0o755}) } catch(e) { if(e.code!=='EEXIST') throw e } }
      const next = openSync(child,flags)
      closeSync(fd)
      fd = next
      current = join(current,part)
      if (fstatSync(fd).dev !== first.dev || mountId(fd)!==mounted) throw unavailable()
    }
    if (!writable(pathAtFd(fd,current))) throw denied()
    return {fd,path,at:pathAtFd(fd,path),volume,close:()=>closeSync(fd)}
  } catch(e) { closeSync(fd); throw e.status ? e : e.code==='ENOENT' ? error('STORAGE_FOLDER_MISSING','所选文件夹不存在',404) : denied() }
}

export function browseStorage(store, path) {
  path = safePath(path)
  const dir = openVolumeDir(store.root,path)
  try {
    const dirs = dir.volume.kind === 'system' ? [] : readdirSync(dir.at,{withFileTypes:true})
      .filter(e=>e.isDirectory() && !e.name.startsWith('.') && e.name!=='_cache')
      .map(e=>({name:e.name,path:join(path,e.name)})).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'))
    return {path,parent:path===dir.volume.browseRoot?null:dirname(path),dirs}
  } finally { dir.close() }
}

export function makeStorageDir(store,path,name) {
  nameOf(name)
  const dir = openVolumeDir(store.root,path)
  try {
    if (dir.volume.kind!=='hdd') throw denied()
    try { mkdirSync(join(dir.at,name),{mode:0o755}) }
    catch(e) { throw e.code==='EEXIST' ? error('FOLDER_EXISTS','已有同名文件或目录',409) : error('FOLDER_CREATE_FAILED','无法在这个共享目录中创建文件夹',409) }
    return {path:join(dir.path,name)}
  } finally { dir.close() }
}

export function setDefaultStorage(store,path) {
  path = safePath(path)
  protectWorkspaces(store,path)
  const dir = openVolumeDir(store.root,path,{create:true})
  try {
    store.update(({config})=>{config.storage={defaultDataRoot:dir.path,defaultVolumeId:dir.volume.id}})
  } finally { dir.close() }
  return {ok:true,...storageStatus(store)}
}

export function dataSelection(store, requested, expectedVolume) {
  const state = store.config().storage ?? (!requested && storageStatus(store))
  const path = safePath(requested ?? state.defaultDataRoot)
  const volume = volumeFor(discoverVolumes(store.root,{forPath:path}),store.root,path,
    expectedVolume || ((!requested || path===state?.defaultDataRoot) ? state?.defaultVolumeId : undefined))
  protectWorkspaces(store,path)
  return {path,volume}
}

const locationsFile = (store,id) => {
  if (!validId(id)) throw denied()
  return join(privateDirectory(join(store.paths.apps,id)),'.workspace-locations.json')
}
function locations(file) {
  try {return readJson(file)} catch(e) {if (e.code==='ENOENT') return []; throw e}
}

export function prepareWorkspace(store,template,id,selection) {
  const {path,volume} = selection
  if (volume.kind==='system') return {workspaceDir:privateDirectory(join(store.paths.apps,id,'workspace')),workspaceStorage:null}
  const file = locationsFile(store,id)
  const receipt = locations(file)
  const dir = openVolumeDir(store.root,path,{volumeId:volume.id,create:true})
  try {
    const old = receipt.find(item=>item.dataRoot===path && item.volumeId===volume.id)
    if (old) {
      if (old.pendingInode) {
        const current=openVolumeDir(store.root,old.path,{volumeId:old.volumeId})
        try {
          const inode=String(fstatSync(current.fd,{bigint:true}).ino)
          if (inode!==old.inode && inode!==old.pendingInode) throw unavailable()
          old.inode=inode
          delete old.pendingInode
          writeJson(file,receipt)
        } finally {current.close()}
      }
      const pinned = openRecordedWorkspace(store,old)
      pinned.close()
      return {workspaceDir:old.path,workspaceStorage:old}
    }
    const label = nameOf(template.defaultDataSubdir || template.id)
    const base = id===template.id ? label : nameOf(label+'-'+id)
    let name = base
    try {mkdirSync(join(dir.at,name),{mode:0o755})}
    catch(e) {
      if (e.code!=='EEXIST') throw e
      // Never adopt or purge a pre-existing shared directory.
      name = base+'-'+randomUUID().slice(0,8)
      mkdirSync(join(dir.at,name),{mode:0o755})
    }
    const child = openSync(join(dir.at,name),flags)
    try {
      const stat = fstatSync(child,{bigint:true})
      const saved = {path:join(path,name),dataRoot:path,volumeId:volume.id,inode:String(stat.ino),appId:id}
      writeJson(file,[...receipt,saved])
      return {workspaceDir:saved.path,workspaceStorage:saved}
    } finally {closeSync(child)}
  } finally {dir.close()}
}

function openWorkspaceDirectory(root,location) {
  if (!location || !validId(location.appId) || dirname(location.path)!==location.dataRoot || location.path===location.dataRoot) throw denied()
  const dir = openVolumeDir(root,location.path,{volumeId:location.volumeId})
  if (dir.volume.kind!=='hdd') {dir.close(); throw unavailable()}
  return dir
}

export function openWorkspace(root,location) {
  const dir = openWorkspaceDirectory(root,location)
  if (String(fstatSync(dir.fd,{bigint:true}).ino)!==location.inode) {dir.close(); throw unavailable()}
  return dir
}

export function writeWorkspaceMarker(dir,marker) {
  writeFileSync(join(dir.at,marker),'',{flag:'wx',mode:0o600})
}

// A FUSE implementation may allocate new inode numbers when it reconnects.
// The private receipt and the marker in the actual directory must agree.
// Purge still uses the original inode check in openWorkspace.
export function openRecordedWorkspace(store,location,{enroll=false} = {}) {
  const dir=openWorkspaceDirectory(store.root,location)
  try {
    const stat=fstatSync(dir.fd,{bigint:true})
    const exact=String(stat.ino)===location.inode
    if (!/^fuse(?:\.|$)/.test(dir.volume.filesystem)) {
      if (!exact) throw unavailable()
      return dir
    }
    const file=locationsFile(store,location.appId), receipt=locations(file)
    const owned=receipt.find(item=>item.path===location.path && item.inode===location.inode && item.volumeId===location.volumeId)
    const marker=owned?.marker
    if (marker && !/^\.nas-relay-workspace-[a-f0-9-]{36}$/.test(marker)) throw unavailable()
    const entry=marker && lstatSync(join(dir.at,marker),{bigint:true,throwIfNoEntry:false})
    if (entry) {
      if (!entry.isFile() || entry.dev!==stat.dev || entry.nlink!==1n || entry.size!==0n) throw unavailable()
      dir.marker=marker
      return dir
    }
    if (!exact) throw unavailable()
    if (enroll && owned) {
      const name=marker || '.nas-relay-workspace-'+randomUUID()
      if (!marker) {
        owned.marker=name
        writeJson(file,receipt)
      }
      writeWorkspaceMarker(dir,name)
      dir.marker=name
    }
    return dir
  } catch (e) { dir.close(); throw e }
}

export function recordCopiedWorkspace(store,location,inode,pending) {
  if (!location) return
  const file=locationsFile(store,location.appId), items=locations(file)
  const saved=items.find(v=>v.path===location.path && v.volumeId===location.volumeId && v.inode===location.inode)
  if (!saved) throw unavailable()
  if (pending) saved.pendingInode=inode
  else {saved.inode=inode; delete saved.pendingInode}
  writeJson(file,items)
  if (!pending) location.inode=inode
}

export function cleanCopyStage(fd,path) {
  emptyDirectory(fd,path,fstatSync(fd).dev,mountId(fd))
}

export function removePrivateAppChild(parent,name) {
  const path=join(parent,name)
  const entry=lstatSync(path,{throwIfNoEntry:false})
  if (!entry) return
  if (!entry.isDirectory()) {unlinkSync(path);return}
  let mounts=[]
  try {mounts=readMounts()} catch(e) {if(e.code!=='ENOENT') throw e}
  if (mounts.some(m=>within(path,m.point))) throw error('NESTED_MOUNT','目录中仍有挂载卷，请先卸载该挂载后重试清理',409)
  const outer=openSync(parent,flags)
  try {
    const target=join(pathAtFd(outer,parent),name),fd=openSync(target,flags)
    try {
      if (!sameMount(outer,fd)) throw denied()
      cleanCopyStage(fd,path)
      if (lstatSync(target,{bigint:true}).ino!==fstatSync(fd,{bigint:true}).ino) throw denied()
      rmdirSync(target)
    } finally {closeSync(fd)}
  } finally {closeSync(outer)}
}

function emptyDirectory(fd,path,device,mount) {
  const at = pathAtFd(fd,path)
  for (const item of readdirSync(at,{withFileTypes:true})) {
    const child = join(at,item.name)
    if (!item.isDirectory()) {unlinkSync(child); continue}
    const childFd = openSync(child,flags)
    try {
      if (fstatSync(childFd).dev!==device || mountId(childFd)!==mount) throw denied()
      emptyDirectory(childFd,join(path,item.name),device,mount)
      const live = lstatSync(child,{bigint:true})
      if (live.ino!==fstatSync(childFd,{bigint:true}).ino || !live.isDirectory()) throw denied()
      rmdirSync(child)
    } finally {closeSync(childFd)}
  }
}

// Only a privately recorded directory created for this app may be purged.
// Old granted workspaces and locations retained after a switch stay intact.
export function purgeWorkspace(store,id,location) {
  if (!location) return
  const file = locationsFile(store,id)
  const receipt = locations(file)
  if (location.appId!==id || dirname(location.path)!==location.dataRoot) throw denied()
  const info = storageStatus(store)
  if (within(location.path,info.defaultDataRoot) || info.volumes.some(v=>within(location.path,v.mountPoint)) ||
      store.apps().some(app=>app.id!==id && app.runtime.workspaceDir && within(location.path,app.runtime.workspaceDir))) throw denied()
  const parent = openVolumeDir(store.root,location.dataRoot,{volumeId:location.volumeId})
  try {
    const target = join(parent.at,basename(location.path))
    if (lstatSync(target,{throwIfNoEntry:false})) {
      if (!receipt.some(item=>item.path===location.path && item.inode===location.inode && item.volumeId===location.volumeId) ||
          location.inode==='0' || String(fstatSync(parent.fd,{bigint:true}).ino)===location.inode) throw denied()
      const dir = openWorkspace(store.root,location)
      try {
        emptyDirectory(dir.fd,dir.path,fstatSync(dir.fd).dev,mountId(dir.fd))
        if (String(lstatSync(target,{bigint:true}).ino)!==location.inode) throw denied()
        rmdirSync(target)
      } finally {dir.close()}
    }
    writeJson(file,receipt.filter(item=>item.path!==location.path))
  } finally {parent.close()}
}
