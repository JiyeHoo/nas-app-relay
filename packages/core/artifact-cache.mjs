import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import {readJson} from './atomic-fs.mjs';
import {openVolumeDir, sameMount, storageStatus} from './storage.mjs';
import {createStore} from './state-store.mjs';
import {getCatalog} from './store-registry.mjs';

const maxSize = 384 * 1024 * 1024;
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const directoryFlags = readFlags | constants.O_DIRECTORY;
const pinned = (handle, path) => process.platform === 'linux' ? '/proc/self/fd/' + handle.fd : path;
const failure = (status,code,message) => Object.assign(new Error(message),{status,code});

function verify(stat, directory) {
  const valid = directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1;
  const permissions = directory ? 0o700 : 0o600;
  if (!valid || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== permissions)
    throw new Error(directory ? '缓存目录须属于当前用户且权限为 0700' : '制品须为当前用户拥有的 0600 普通文件');
}

async function copyChecked(source, dest, size, approvedHashes, signal) {
  signal?.throwIfAborted();
  const output = await open(dest, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(256 * 1024);
    let count = 0;
    for (;;) {
      signal?.throwIfAborted();
      const {bytesRead} = await source.read(buffer,0,buffer.length,null);
      if (!bytesRead) break;
      count += bytesRead;
      if (count > size) throw failure(422,'ARTIFACT_MISMATCH','校验期间文件大小发生变化，请重新导入完整安装包');
      const chunk = buffer.subarray(0,bytesRead);
      hash.update(chunk);
      await output.writeFile(chunk);
    }
    const digest = hash.digest('hex');
    if (count !== size || !approvedHashes.includes(digest)) throw failure(422,'ARTIFACT_MISMATCH','安装包大小或 SHA-256 与所选模板不符，请检查版本和安装方式');
    await output.sync();
    signal?.throwIfAborted();
    return digest;
  } catch (err) {
    await unlink(dest);
    throw err;
  } finally { await output.close(); }
}

async function cacheDirectory(root, handles, create = false) {
  let parent;
  for (const part of [root, 'state', 'artifacts']) {
    const path = parent ? join(parent,part) : part;
    if (create && part === 'artifacts') {
      try { await mkdir(path,{mode:0o700}); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const handle = await open(path,directoryFlags);
    handles.push(handle);
    verify(await handle.stat(),true);
    parent = pinned(handle,path);
  }
  return parent;
}

export function selectedCache(root,store) {
  let storage;
  if (store) storage=store.config().storage ?? storageStatus(store);
  else {
    try { storage=readJson(join(root,'state/config.json')).storage ?? storageStatus(createStore(root)); }
    catch(e) { if (e.code!=='ENOENT') throw e; }
  }
  return storage?.defaultVolumeId && storage.defaultVolumeId!=='system' ? storage : null;
}

async function sharedCache(root,location,handles,create) {
  const dir=openVolumeDir(root,location.defaultDataRoot,{volumeId:location.defaultVolumeId,create});
  handles.push(dir);
  const path=join(dir.at,'_cache');
  if (create) {
    try { await mkdir(path,{mode:0o755}); } catch(e) { if (e.code!=='EEXIST') throw e; }
  }
  const handle=await open(path,directoryFlags);
  handles.push(handle);
  if (!sameMount(handle.fd,dir.fd)) throw new Error('缓存位于其他数据卷');
  return pinned(handle,join(dir.path,'_cache'));
}

async function openSource(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.length > 4096 || /[\x00-\x1f]/.test(path) ||
      path.endsWith('/') || path.endsWith('/.') || path.split('/').includes('..')) {
    throw failure(400,'INVALID_SOURCE_PATH','请填写 NAS 上安装包的绝对文件路径');
  }
  const parts = path.split('/').filter(part => part && part !== '.');
  const name = parts.pop();
  if (!name) throw failure(400,'INVALID_SOURCE_PATH','请选择安装包文件');
  let directory = '/';
  let handle = await open(directory,directoryFlags);
  try {
    for (const part of parts) {
      directory = join(pinned(handle,directory),part);
      const next = await open(directory,directoryFlags);
      await handle.close();
      handle = next;
    }
    return await open(join(pinned(handle,directory),name),readFlags);
  } catch {
    throw failure(400,'INVALID_SOURCE_PATH','请确认安装包存在、可读，并填写实际文件与目录路径，路径中不能包含软链接');
  } finally { await handle.close(); }
}

export async function importArtifact(root, input, templates, store) {
  const catalog = templates ?? getCatalog(store ?? createStore(root)).templates;
  const template = catalog.find(item => item.id === input.templateId);
  const release = template?.versions.find(item => item.version === input.version);
  const approved = (release?.strategies ?? []).filter(item => item.type === input.strategy &&
    (input.sha256 === undefined || item.sha256 === input.sha256)).map(item => item.sha256);
  if (!approved.length) throw failure(400,'INVALID_ARTIFACT_SELECTION','请选择已上架的应用版本和对应的安装包');
  const source = await openSource(input.sourcePath);
  const handles = [source];
  let temporary;
  try {
    const stat = await source.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > maxSize)
      throw failure(400,'INVALID_SOURCE_FILE','请选择非空的普通安装包文件，大小上限约 403 MB');
    const location = selectedCache(root,store);
    const cache = location ? await sharedCache(root,location,handles,true) : await cacheDirectory(root,handles,true);
    const stage = join(cache,'.import-' + randomUUID());
    const sha256 = await copyChecked(source,stage,stat.size,approved);
    temporary = stage;
    const file = join(cache,sha256);
    if (location) {
      const original=await handles.at(-1).stat({bigint:true});
      const current=await sharedCache(root,location,handles,false);
      const live=await lstat(current+'/.',{bigint:true});
      if (original.dev!==live.dev || original.ino!==live.ino) throw failure(409,'VOLUME_UNAVAILABLE','导入期间数据盘已变化，请重新挂载后再试');
    }
    const previous = await lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (previous && location && (!previous.isFile() || previous.nlink>1)) throw new Error('共享缓存目录中存在链接或非常规文件');
    if (previous && !location) verify(previous,false);
    if (!previous || previous.dev !== stat.dev || previous.ino !== stat.ino) {
      await rename(stage,file);
      temporary = undefined;
      try { await handles.at(-1).sync(); }
      catch(e) { if (!location || !['EINVAL','ENOTSUP','EOPNOTSUPP'].includes(e.code)) throw e; }
    }
    return {ok:true, templateId:template.id, version:release.version, strategy:input.strategy, sha256, sizeBytes:stat.size,
      bytes:stat.size,cachedPath:join(location ? join(location.defaultDataRoot,'_cache') : join(root,'state/artifacts'),sha256)};
  } catch (error) {
    if (error.status) throw error;
    if (error.code === 'ENOSPC' || error.code === 'EDQUOT') throw failure(507,'DISK_FULL','存储空间不足，请释放空间后重试');
    throw failure(409,'ARTIFACT_IMPORT_FAILED','无法写入私有安装包缓存，请检查缓存目录权限和文件状态');
  } finally {
    try { if (temporary) await unlink(temporary); }
    finally { await Promise.all(handles.map(handle => handle.close())); }
  }
}

// The cache is optional. Treat only an actual missing path as a miss; never
// hide a symlink, permission error or corrupt release behind an online fetch.
export async function materializeCachedArtifact(root, strategy, dir, {signal,reportProgress=()=>{}} = {}) {
  signal?.throwIfAborted();
  const handles = [];
  let readingCache = true;
  try {
    const {sha256,url} = strategy;
    if (!isAbsolute(root) || !isAbsolute(dir) || !/^[0-9a-f]{64}$/.test(sha256)) throw new Error('无效的制品缓存配置');
    const name = basename(new URL(url).pathname);
    if (!/^[A-Za-z0-9][A-Za-z0-9.+_-]*$/.test(name)) throw new Error('无效的官方文件名');
    const location = selectedCache(root);
    let source,offline;
    if (location) {
      try {
        const parent=await sharedCache(root,location,handles,false);
        source=await open(join(parent,sha256),readFlags);
      } catch(e) {
        if (e.code==='VOLUME_UNAVAILABLE') offline=e;
        else if (e.code!=='ENOENT' && e.code!=='STORAGE_FOLDER_MISSING') throw e;
      }
    }
    const shared = !!source;
    if (!source) {
      try {
        const parent = await cacheDirectory(root,handles);
        source = await open(join(parent,sha256),readFlags);
      } catch(e) { if (e.code==='ENOENT' && offline) throw offline; throw e; }
    }
    handles.push(source);
    readingCache = false;
    const stat = await source.stat();
    if (shared) {
      if (!stat.isFile() || stat.nlink>1) throw new Error('共享缓存制品须为普通文件');
    } else verify(stat,false);
    if (stat.size <= 0 || stat.size > maxSize) throw new Error('缓存制品超出大小范围');
    const destination = join(dir,name);
    reportProgress({kind:'verify'});
    await copyChecked(source,destination,stat.size,[sha256],signal);
    return destination;
  } catch (err) {
    if (readingCache && err.code === 'ENOENT') return null;
    if (signal?.aborted) throw err;
    if (err.code==='VOLUME_UNAVAILABLE') throw err;
    throw Object.assign(new Error('私有制品缓存校验失败：' + err.message,{cause:err}),{code:'INVALID_ARTIFACT_CACHE'});
  } finally {
    await Promise.all(handles.map(handle => handle.close()));
  }
}
