import { createHash } from 'node:crypto'
import { constants, createWriteStream, mkdtempSync, rmSync, statfsSync } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { consoleArchiveLimit, consoleDigest, compareConsoleVersions, stableVersion } from './console-manifest.mjs'
import { extractConsoleArchive } from './binary-archive.mjs'
import { stageConsoleRelease } from './console-release.mjs'
import { fetchTrusted, mirrorUrl } from './store-http.mjs'
import { privateDirectory } from './paths.mjs'
import { problem } from './console-transaction.mjs'

const archiveRoot = 'nas-app-relay'
const roots = /^(?:packages(?:\/(?:cli|core|daemon|plugin|ui)(?:\/.*)?)?|scripts(?:\/.*)?|templates(?:\/.*)?|examples(?:\/dsh-relay(?:\/.*)?)?|package\.json|release-meta\.json)$/

async function saveArchive(body, dest, sha256, bytes, signal) {
  let count = 0
  const hash = createHash('sha256')
  await pipeline(body, async function* (source) {
    for await (const chunk of source) {
      count += chunk.length
      if (count > consoleArchiveLimit || (bytes && count > bytes)) throw Error('应用中心安装包超过发布大小')
      hash.update(chunk)
      yield chunk
    }
  }, createWriteStream(dest,{flags:'wx',mode:0o600}),{signal})
  if (!count || (bytes && count !== bytes) || hash.digest('hex') !== sha256) throw Error('安装包 SHA-256 或大小不匹配')
}

async function onlineArchive(store, entry, dest, fetchImpl) {
  const { url, sha256, bytes } = entry.artifact
  const prefix = store.config().store.githubMirrorPrefix
  const mirror = mirrorUrl(url,prefix)
  let last
  for (const candidate of mirror ? [mirror,url] : [url]) {
    const signal = AbortSignal.timeout(90000)
    try {
      const response = await fetchTrusted(candidate,{mirrorPrefix:candidate === mirror ? prefix : '',signal,fetchImpl})
      try {
        if (response.status !== 200 || !response.body) throw Error('安装包下载失败，HTTP ' + response.status)
        await saveArchive(response.body,dest,sha256,bytes,signal)
        return
      } finally { await response.body?.cancel().catch(()=>{}) }
    } catch (error) { last=error; rmSync(dest,{force:true}) }
  }
  throw last
}

async function offlineArchive(sourcePath, sha256, dest) {
  if (typeof sourcePath !== 'string' || !isAbsolute(sourcePath) || !consoleDigest(sha256)) {
    throw problem(400,'INVALID_OFFLINE_UPDATE','请输入官方安装包绝对路径及 SHA-256')
  }
  const file = await open(sourcePath,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size < 1 || stat.size > consoleArchiveLimit) throw Error('请选用 32 MiB 以内的官方普通安装包')
    await saveArchive(file.createReadStream({autoClose:false}),dest,sha256,stat.size)
  } finally { await file.close() }
}

export async function prepareConsoleArchive(store, running, {entry, sourcePath, sha256, fetchImpl, onPhase}) {
  const fs = statfsSync(store.paths.state)
  if (fs.bavail * fs.bsize < 3 * consoleArchiveLimit) throw Error('系统盘可用空间不足，请留出至少 96 MiB')
  const downloads = privateDirectory(join(store.paths.state,'self-update','downloads'))
  const directory = mkdtempSync(join(downloads,'package-'))
  const file = join(directory,'archive.tar.gz')
  const extracted = privateDirectory(join(directory,'unpacked'))
  try {
    if (entry) await onlineArchive(store,entry,file,fetchImpl)
    else await offlineArchive(sourcePath,sha256,file)
    onPhase('verifying')
    await extractConsoleArchive(file,extracted,{limit:consoleArchiveLimit, checkPath(path,folder) {
      if (!path || (folder && path === archiveRoot)) return
      if (!path.startsWith(archiveRoot + '/') || !roots.test(path.slice(archiveRoot.length+1)) ||
          path.split('/').some(name=>name.startsWith('.') || name === 'node_modules')) throw Error('安装包包含不允许的文件路径')
    }})
    const source = join(extracted,archiveRoot)
    const meta = JSON.parse(await readFile(join(source,'release-meta.json'),'utf8'))
    const { version, releaseHash, pluginHash, minNodeVersion } = meta ?? {}
    if (!stableVersion(version) || !consoleDigest(releaseHash) || !consoleDigest(pluginHash) || !stableVersion(minNodeVersion) ||
        compareConsoleVersions(process.versions.node,minNodeVersion) < 0 ||
        compareConsoleVersions(version,running.version) <= 0 ||
        (entry && (entry.version !== version || entry.pluginHash !== pluginHash || entry.minNodeVersion !== minNodeVersion))) {
      throw Error('安装包版本、插件摘要或 Node.js 要求与当前环境不符')
    }
    onPhase('staging',version)
    return stageConsoleRelease(store.root,source,{version,releaseHash,pluginHash})
  } finally { rmSync(directory,{recursive:true,force:true}) }
}
