import { lstatSync, mkdirSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

export function privateDirectory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o700) {
    throw new Error(`目录必须属于当前用户且权限为 0700：${path}`)
  }
  return path
}

export function initializePaths(directory = process.env.NAS_RELAY_ROOT || '/srv/nas-apps') {
  if (!isAbsolute(directory) || resolve(directory) === '/') throw new Error('NAS_RELAY_ROOT 须为独立的绝对目录')
  const root = privateDirectory(resolve(directory))
  const state = privateDirectory(join(root, 'state'))
  const paths = { root, state, apps: privateDirectory(join(root, 'apps')) }
  for (const name of ['locks', 'tasks', 'secrets', 'backups']) paths[name] = privateDirectory(join(state, name))
  return paths
}

export function validId(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(value) && !value.endsWith('-')
}
