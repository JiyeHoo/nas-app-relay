import { chmodSync, createReadStream, createWriteStream, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { addAbortSignal, compose } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { privateDirectory } from './paths.mjs'
import { validBinaryPath } from './template-schema.mjs'

const blockSize = 512
const maxMembers = 2000
const maxBytes = 384 * 1024 ** 2
const maxExpandedBytes = maxBytes + 8 * 1024 ** 2
const maxMetadata = 16 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const archiveError = message => new Error('安装包 TAR 无效：' + message)
const empty = Buffer.alloc(0)
const zeroes = buffer => !buffer.some(byte => byte !== 0)

export function binaryArchivePath(value, directory = false) {
  if (typeof value !== 'string' || !value || value.startsWith('/') || /^[A-Za-z]:/.test(value) ||
      /[\\\x00-\x1f\x7f]/u.test(value) || Buffer.byteLength(value) > 4096) throw archiveError('成员路径不安全')
  const parts = (directory ? value.replace(/\/$/, '') : value).split('/')
  while (parts[0] === '.') parts.shift()
  if ((!parts.length && !directory) || parts.some(part => !part || part === '.' || part === '..' || Buffer.byteLength(part) > 255) ||
      parts[0] === '.relay-release.json') throw archiveError('成员路径不安全')
  return parts.join('/')
}

class TarReader {
  constructor(input) {
    this.input = input[Symbol.asyncIterator]()
    this.chunk = empty
    this.size = 0
  }
  async fill() {
    while (!this.chunk.length) {
      const { value, done } = await this.input.next()
      if (done) return false
      this.chunk = value
      this.size += value.length
      if (this.size > maxExpandedBytes) throw archiveError('解压大小超过限制')
    }
    return true
  }
  async *bytes(size) {
    while (size > 0) {
      if (!await this.fill()) throw archiveError('归档提前结束')
      const part = this.chunk.subarray(0, size)
      this.chunk = this.chunk.subarray(part.length)
      size -= part.length
      yield part
    }
  }
  async read(size) {
    const parts = []
    for await (const part of this.bytes(size)) parts.push(part)
    return Buffer.concat(parts, size)
  }
  async skip(size) {
    for await (const part of this.bytes(size)) { /* Discard bytes during validation. */ }
  }
  async finish() {
    while (await this.fill()) {
      if (!zeroes(this.chunk)) throw archiveError('归档结束标记后存在额外内容')
      this.chunk = empty
    }
  }
}

function field(bytes) {
  const end = bytes.indexOf(0)
  if (end < 0) return utf8.decode(bytes)
  if (!zeroes(bytes.subarray(end))) throw archiveError('头部字段无效')
  return utf8.decode(bytes.subarray(0, end))
}

function octal(bytes) {
  const match = /^ *([0-7]+)[\0 ]*$/.exec(bytes.toString('latin1'))
  if (!match) throw archiveError('头部数字字段无效')
  return Number.parseInt(match[1], 8)
}

function readHeader(block) {
  let checksum = 0
  for (let i = 0; i < block.length; i++) checksum += i >= 148 && i < 156 ? 32 : block[i]
  if (octal(block.subarray(148, 156)) !== checksum) throw archiveError('头部校验和不匹配')
  const magic = block.subarray(257, 263).toString('latin1')
  if (!['ustar\0', 'ustar ', '\0\0\0\0\0\0'].includes(magic)) throw archiveError('归档格式不受支持')
  const prefix = magic === 'ustar\0' ? field(block.subarray(345, 500)) : ''
  const name = field(block.subarray(0, 100))
  const size = octal(block.subarray(124, 136))
  if (size > maxBytes) throw archiveError('成员大小超过限制')
  return { name: prefix ? `${prefix}/${name}` : name, size, mode: octal(block.subarray(100, 108)), type: block[156] }
}

const paxMetadata = new Set(['atime', 'ctime', 'mtime', 'uid', 'gid', 'uname', 'gname', 'comment', 'charset', 'hdrcharset'])

function readPax(bytes) {
  let path
  while (bytes.length) {
    const space = bytes.indexOf(32)
    const length = bytes.subarray(0, space).toString('latin1')
    const end = Number(length)
    if (space < 1 || !/^\d+$/.test(length) || end <= space + 3 || end > bytes.length || bytes[end - 1] !== 10)
      throw archiveError('PAX 元数据格式无效')
    const content = utf8.decode(bytes.subarray(space + 1, end - 1))
    const equal = content.indexOf('=')
    if (equal < 1) throw archiveError('PAX 元数据格式无效')
    const key = content.slice(0, equal)
    if (key === 'path' && path === undefined) path = content.slice(equal + 1)
    else if (!paxMetadata.has(key)) throw archiveError('PAX 元数据字段不受支持')
    bytes = bytes.subarray(end)
  }
  return {path}
}

async function scan(file, binary, staging, signal, { checkPath, limit = maxBytes } = {}) {
  signal?.throwIfAborted()
  const input = compose(createReadStream(file), createGunzip())
  if (signal) addAbortSignal(signal, input)
  const reader = new TarReader(input)
  const members = new Map()
  const parents = new Set()
  let count = 0, total = 0, metadata
  try {
    for (;;) {
      const block = await reader.read(blockSize)
      if (zeroes(block)) break
      if (++count > maxMembers) throw archiveError('成员数量超过限制')
      const header = readHeader(block)
      const { type, size } = header
      if (type === 120 || type === 76) { // POSIX PAX or GNU long path for the following member.
        if (metadata || size > maxMetadata) throw archiveError('归档扩展无效')
        const bytes = await reader.read(size)
        metadata = type === 120 ? readPax(bytes) : {path:field(bytes)}
      } else {
        const directory = type === 53
        if (!directory && type !== 48 && type !== 0) throw archiveError('只允许目录和普通文件')
        if (directory && size) throw archiveError('目录成员不能包含数据')
        const path = binaryArchivePath(metadata?.path ?? header.name, directory)
        metadata = undefined
        checkPath?.(path, directory)
        if (members.has(path) || (!directory && parents.has(path))) throw archiveError('成员路径重复或冲突')
        for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) {
          if (members.get(parent) === 'file') throw archiveError('父目录路径冲突')
          parents.add(parent)
        }
        members.set(path, directory ? 'directory' : 'file')
        total += size
        if (total > limit) throw archiveError('解压大小超过限制')
        if (staging) {
          const target = join(staging, path)
          mkdirSync(directory ? target : dirname(target), { mode: 0o700, recursive: true })
          if (!directory) await pipeline(reader.bytes(size),
            createWriteStream(target, { flags: 'wx', mode: 0o600 | (header.mode & 0o100) }), { signal })
        } else await reader.skip(size)
      }
      await reader.skip((blockSize - size % blockSize) % blockSize)
    }
    if (metadata || !zeroes(await reader.read(blockSize))) throw archiveError('归档结束标记不完整')
    await reader.finish()
    if (binary && members.get(binary) !== 'file') throw archiveError('缺少清单中指定的普通二进制文件')
  } finally { input.destroy() }
}

export async function installSingleBinary(staging, file, strategy, { signal } = {}) {
  signal?.throwIfAborted()
  if (!validBinaryPath(strategy.binary) || binaryArchivePath(strategy.binary) !== strategy.binary) throw new Error('二进制文件相对路径无效')
  staging = realpathSync(privateDirectory(staging))
  if (readdirSync(staging).length) throw new Error('单二进制安装需要空的暂存目录')
  const binary = join(staging, strategy.binary)
  if (strategy.format === 'raw') {
    mkdirSync(dirname(binary), { mode: 0o700, recursive: true })
    // The downloaded file is private already. Never overwrite anything in staging.
    await pipeline(createReadStream(file), createWriteStream(binary, { flags: 'wx', mode: 0o600 }), { signal })
  } else if (strategy.format === 'tar.gz') {
    await scan(file, strategy.binary, undefined, signal)
    await scan(file, strategy.binary, staging, signal)
  } else throw new Error('不支持的单二进制制品格式')
  signal?.throwIfAborted()
  if (!lstatSync(binary, { throwIfNoEntry: false })?.isFile() || realpathSync(binary) !== binary)
    throw new Error('指定二进制文件不在暂存目录内')
  chmodSync(binary, 0o700)
}

export async function extractConsoleArchive(file, staging, {checkPath, limit, signal}) {
  staging = realpathSync(privateDirectory(staging))
  if (readdirSync(staging).length) throw new Error('应用中心安装需要空的暂存目录')
  await scan(file, null, staging, signal, {checkPath, limit})
}
