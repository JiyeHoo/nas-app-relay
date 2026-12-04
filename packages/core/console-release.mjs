import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { readJson, syncDirectory, writeJson } from './atomic-fs.mjs'
import { consoleDigest, stableVersion } from './console-manifest.mjs'
import { privateDirectory } from './paths.mjs'

export const releasePaths = ['package.json', 'packages', 'scripts', 'templates', 'examples/dsh-relay']
export const releaseTarget = value => typeof value === 'string' && /^console-releases\/[a-f0-9]{64}$/.test(value)

export function currentRelease(root) {
  const file = join(root, 'current')
  const info = lstatSync(file, {throwIfNoEntry:false})
  if (!info) return null
  const target = info.isSymbolicLink() && readlinkSync(file)
  if (!releaseTarget(target)) throw new Error('current 已由其他部署使用，请选用独立 NAS_RELAY_ROOT')
  return target
}

export function replaceCurrent(root, target) {
  if (!target) {
    if (currentRelease(root)) unlinkSync(join(root, 'current'))
    syncDirectory(root)
    return
  }
  if (!releaseTarget(target) || !lstatSync(join(root, target), {throwIfNoEntry:false})?.isDirectory()) throw new Error('发行目录无效')
  const link = join(root, '.current-' + randomUUID())
  symlinkSync(target, link)
  try { renameSync(link, join(root, 'current')); syncDirectory(root) }
  finally { rmSync(link, {force:true}) }
}

function walk(root, path, onFile) {
  const info = lstatSync(join(root, path))
  if (info.isDirectory()) {
    for (const child of readdirSync(join(root,path)).sort()) {
      if (!child.startsWith('.') && child !== 'node_modules') walk(root, join(path,child), onFile)
    }
  } else if (info.isFile() && info.nlink === 1) {
    onFile(path, readFileSync(join(root,path)), info.mode & 0o111 ? 0o700 : 0o600)
  } else throw new Error('发行目录存在不支持的文件类型：' + path)
}

function hashRelease(root, paths, onFile) {
  const hash = createHash('sha256')
  for (const path of paths) {
    if (path === 'templates' && !existsSync(join(root,path))) continue
    walk(root,path,(name,data,mode) => {
      hash.update(JSON.stringify([name, data.length]) + '\n').update(data)
      onFile?.(name,data,mode)
    })
  }
  return hash.digest('hex')
}

export function readRelease(root, target, {verify = false} = {}) {
  if (!releaseTarget(target)) return null
  const dir = join(root,target)
  if (!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()) return null
  const releaseHash = target.split('/')[1]
  const version = JSON.parse(readFileSync(join(dir,'package.json'),'utf8')).version
  const metaPath = join(dir,'release-meta.json')
  const pluginHash = !verify && existsSync(metaPath) ? readJson(metaPath).pluginHash : hashRelease(dir,['packages/plugin'])
  if (!stableVersion(version) || !consoleDigest(pluginHash) || (verify && hashRelease(dir,releasePaths) !== releaseHash)) {
    throw new Error('发行目录内容校验失败')
  }
  return { target, releaseHash, version, pluginHash }
}

export function stageConsoleRelease(root, source, expected) {
  const releases = privateDirectory(join(root,'console-releases'))
  const stage = mkdtempSync(join(releases,'.stage-'))
  try {
    const releaseHash = hashRelease(source, releasePaths, (path, data, mode) => {
      const dest = join(stage,path)
      privateDirectory(dirname(dest))
      writeFileSync(dest,data,{flag:'wx',mode})
    })
    const version = JSON.parse(readFileSync(join(stage,'package.json'),'utf8')).version
    const pluginHash = hashRelease(stage,['packages/plugin'])
    if (!stableVersion(version) || (expected && (expected.version !== version || expected.pluginHash !== pluginHash ||
        expected.releaseHash !== releaseHash))) throw new Error('安装包版本或文件摘要与发布信息不匹配')
    for (const path of ['packages/daemon/main.mjs','packages/plugin/openclaw.plugin.json','packages/ui/index.html','scripts/install.sh']) {
      if (!lstatSync(join(stage,path),{throwIfNoEntry:false})?.isFile()) throw new Error('安装包缺少必要文件：' + path)
    }
    const dir = join(releases,releaseHash)
    const result = { target:relative(root,dir), releaseHash, version, pluginHash }
    writeJson(join(stage,'release-meta.json'),{releaseHash,version,pluginHash})
    if (!existsSync(dir)) {
      renameSync(stage,dir)
      syncDirectory(releases)
    } else {
      readRelease(root,result.target,{verify:true})
      const metadata = join(dir,'release-meta.json')
      if (!existsSync(metadata)) writeJson(metadata,{releaseHash,version,pluginHash})
    }
    return result
  } finally { rmSync(stage,{recursive:true,force:true}) }
}

export function releaseMetadata(source) {
  return { version:JSON.parse(readFileSync(join(source,'package.json'),'utf8')).version,
    releaseHash:hashRelease(source,releasePaths), pluginHash:hashRelease(source,['packages/plugin']) }
}

