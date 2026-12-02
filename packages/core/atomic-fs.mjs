import {
  constants as F, closeSync, fstatSync, fsyncSync, lstatSync, openSync,
  readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { dirname, basename, join } from 'node:path'

export function readPrivate(path, maxBytes = 16 * 1024 * 1024) {
  const fd = openSync(path, F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o600 || stat.size > maxBytes) {
      throw new Error(`文件必须属于当前用户且权限为 0600，并符合大小限制：${path}`)
    }
    return readFileSync(fd, 'utf8')
  } finally { closeSync(fd) }
}

export function syncDirectory(directory) {
  const fd = openSync(directory, F.O_RDONLY | F.O_DIRECTORY)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

export function writePrivate(path, content) {
  const existing = lstatSync(path, { throwIfNoEntry: false })
  if (existing && (!existing.isFile() || existing.uid !== process.getuid() || existing.nlink !== 1)) {
    throw new Error(`拒绝覆盖非私有常规文件：${path}`)
  }
  const directory = dirname(path)
  const tmp = join(directory, `.${basename(path)}.${randomUUID()}.tmp`)
  const fd = openSync(tmp, F.O_CREAT | F.O_EXCL | F.O_WRONLY | F.O_NOFOLLOW, 0o600)
  try {
    try { writeFileSync(fd, content); fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(tmp, path)
    syncDirectory(directory)
  } catch (error) {
    try { unlinkSync(tmp) } catch (cleanup) { if (cleanup.code !== 'ENOENT') throw cleanup }
    throw error
  }
}

export function readJson(path) { return JSON.parse(readPrivate(path)) }
export function writeJson(path, data) { writePrivate(path, JSON.stringify(data, null, 2) + '\n') }

let bootId, ownIdentity

export function processStartIdentity(pid, start) {
  return createHash('sha256').update(String(pid) + '/' + start).digest('hex').slice(0, 32)
}

export function processIdentity(pid = process.pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('无效进程号')
  if (pid === process.pid && ownIdentity) return ownIdentity
  let start
  if (process.platform === 'linux') {
    bootId ??= readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()
    let stat
    try { stat = readFileSync('/proc/' + pid + '/stat', 'utf8') }
    catch (err) { if (err.code === 'ENOENT' || err.code === 'ESRCH') return null; throw err }
    // comm in parentheses can contain spaces and parentheses. Fields after it
    // start at #3 (state); #22 is starttime in clock ticks since boot.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    if (fields[0] === 'Z' || fields[0] === 'X') return null
    if (!/^\d+$/.test(fields[19]) || !bootId) throw new Error('无法核实进程启动标识')
    start = bootId + '.' + fields[19]
  } else {
    const ps = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'state=,lstart='], {
      encoding: 'utf8', timeout: 2000, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    })
    if (ps.error) throw ps.error
    if (ps.status === 1 && !ps.stdout.trim()) return null
    if (ps.status !== 0) throw new Error('无法核实进程启动标识')
    const match = /^(\S+)\s+(.+)$/.exec(ps.stdout.trim())
    if (!match) throw new Error('进程启动时间无效')
    if (match[1].startsWith('Z')) return null
    start = match[2]
  }
  const identity = processStartIdentity(pid, start)
  if (pid === process.pid) ownIdentity = identity
  return identity
}

const pause = new Int32Array(new SharedArrayBuffer(4))

// Each participant owns a unique file. Numbered tickets serialize writers even
// when two processes start together. A crashed owner's ticket can be discarded
// without ever unlinking another process's lock.
export function withFileLock(directory, name, callback, timeoutMs = 4000) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('无效锁名称')
  const prefix = name + '.lock.'
  const own = `${prefix}${process.pid}.${processIdentity()}.${randomUUID()}`
  const claim = join(directory, own)
  function contenders() {
    return readdirSync(directory).filter(file => file.startsWith(prefix) && file !== own).flatMap(file => {
      const [pidPart, identity, nonce] = file.slice(prefix.length).split('.')
      const pid = Number(pidPart)
      const path = join(directory, file)
      try {
        if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('无效锁文件')
        const current = processIdentity(pid)
        if (!current || (nonce && current !== identity)) {
          unlinkSync(path)
          return []
        }
        const ticket = Number(readPrivate(path, 32))
        if (!Number.isSafeInteger(ticket) || ticket < 0) throw new Error('无效锁序号')
        return [{ file, ticket }]
      } catch (err) { if (err.code === 'ENOENT') return []; throw err }
    })
  }
  writePrivate(claim, '0')
  try {
    const ticket = contenders().reduce((max, item) => Math.max(max, item.ticket), 0) + 1
    writePrivate(claim, String(ticket))
    const deadline = Date.now() + timeoutMs
    while (contenders().some(other => other.ticket === 0 || other.ticket < ticket ||
      (other.ticket === ticket && other.file < own))) {
      if (Date.now() >= deadline) throw Object.assign(new Error('另一个操作正在更新状态，请重试'), { code: 'BUSY', status: 409 })
      Atomics.wait(pause, 0, 0, 15)
    }
    return callback()
  } finally { unlinkSync(claim) }
}
