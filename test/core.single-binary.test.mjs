import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { downloadVerified } from '../packages/core/installer.mjs'
import { binaryArchivePath, installSingleBinary } from '../packages/core/binary-archive.mjs'
import { createSupervisor, desiredTrustedHosts, releaseCommand } from '../packages/core/runtime/process-supervisor.mjs'

const official = 'https://github.com/sample-owner/sample-app/releases/download/v1.0.0/sample'
const asset = 'https://objects.githubusercontent.com/releases/assets/sample'
const content = 'single binary fixture'
const sha256 = createHash('sha256').update(content).digest('hex')

test('generic processes have no launcher-managed trusted hosts', () => {
  const app = { runtime: { wrapper: 'generic-process' }, routing: { enabledChannels: {lan: true, mobile: true} } }
  const config = { channels: {lan: {origin:'http://example.test:8080'}, mobile: {origin:'http://127.0.0.1:5050'}} }
  assert.deepEqual(desiredTrustedHosts(app, config), [])
})

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-single-binary-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('generic readiness refuses a port already bound by another local service', async t => {
  const unrelated = createServer((_req, res) => res.writeHead(200).end())
  const supervisor = createSupervisor({paths: {apps: temp(t)}})
  await new Promise(resolve => unrelated.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await supervisor.close()
    await new Promise(resolve => unrelated.close(resolve))
  })
  const app = { id: 'files', runtime: {wrapper:'generic-process', port:unrelated.address().port} }
  await assert.rejects(supervisor.start(app), /端口已被占用/)
  assert.equal(supervisor.status(app.id).state, 'crashed')
})

test('downloads a GitHub release through an approved redirect and checks the complete content', async t => {
  const dir = temp(t), visited = []
  const file = await downloadVerified({ url: official, sha256 }, dir, async (input, options) => {
    const url = new URL(input).href
    assert.equal(options.redirect, 'manual')
    visited.push(url)
    return url === official ? Response.redirect(asset, 302) : new Response(content)
  })
  assert.deepEqual(visited, [official, asset])
  assert.equal(readFileSync(file, 'utf8'), content)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(dir), ['sample'])
})

test('reports actual bytes for both sized and unsized artifact streams', async t => {
  const chunks = ['single ', 'binary ', 'fixture'].map(piece => Buffer.from(piece))
  for (const totalBytes of [Buffer.byteLength(content), undefined]) {
    const dir = temp(t), progress = []
    const stream = new ReadableStream({ start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    } })
    await downloadVerified({ url: official, sha256 }, dir,
      async () => new Response(stream, { headers: totalBytes ? { 'content-length': String(totalBytes) } : {} }),
      { reportProgress: entry => progress.push(entry) })
    const received = progress.filter((entry, index) => {
      const previous = progress[index - 1]
      return !previous || entry.kind !== previous.kind || entry.receivedBytes !== previous.receivedBytes ||
        entry.totalBytes !== previous.totalBytes
    }).map(({ bytesPerSecond, ...entry }) => {
      if (entry.kind === 'download') assert.ok(Number.isSafeInteger(bytesPerSecond) && bytesPerSecond >= 0)
      else assert.equal(bytesPerSecond, undefined)
      return entry
    })
    assert.deepEqual(received, [
      { kind: 'download', receivedBytes: 0 },
      ...(totalBytes ? [{ kind: 'download', receivedBytes: 0, totalBytes }] : []),
      ...[7, 14, 21].map(receivedBytes => ({ kind: 'download', receivedBytes, ...(totalBytes && { totalBytes }) })),
      { kind: 'verify' },
    ])
  }
})

test('online speed drops to zero when no more bytes arrive', async t => {
  const cancellation = new AbortController(), stalled = Promise.withResolvers()
  const dir = temp(t), reason = new Error('test download cancelled')
  const deadline = setTimeout(() => cancellation.abort(new Error('speed sampling timed out')), 7000)
  const stream = new ReadableStream({ start(controller) { controller.enqueue(Buffer.from('single ')) } })
  let active
  const download = downloadVerified({ url: official, sha256 }, dir, async () => new Response(stream), {
    signal: cancellation.signal,
    reportProgress(progress) {
      if (progress.bytesPerSecond > 0) active = progress
      else if (active && progress.bytesPerSecond === 0) stalled.resolve(progress)
    },
  })
  try {
    const stopped = await Promise.race([stalled.promise, download])
    assert.equal(active.receivedBytes, 7)
    assert.equal(stopped.receivedBytes, 7)
    assert.equal(stopped.bytesPerSecond, 0)
    cancellation.abort(reason)
    await assert.rejects(download, error => error === reason)
    assert.deepEqual(readdirSync(dir), [])
  } finally {
    clearTimeout(deadline)
    if (!cancellation.signal.aborted) cancellation.abort(reason)
    await download.catch(() => {})
  }
})

test('cancelling an active mirror stream removes partial bytes and skips the direct URL', async t => {
  const dir = temp(t), visited = []
  const cancellation = new AbortController()
  const reason = new Error('fixture cancelled')
  const mirrorPrefix = 'https://mirror.example/github/'
  let streamCancelled = false
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from('single ')) },
    cancel() { streamCancelled = true },
  })
  await assert.rejects(downloadVerified({ url: official, sha256 }, dir, async url => {
    visited.push(url)
    return new Response(stream, { headers: { 'content-length': String(Buffer.byteLength(content)) } })
  }, { mirrorPrefix, signal: cancellation.signal, reportProgress(entry) {
    if (entry.receivedBytes > 0) cancellation.abort(reason)
  } }), error => error === reason)
  assert.deepEqual(visited, [mirrorPrefix + official])
  assert.equal(streamCancelled, true)
  assert.deepEqual(readdirSync(dir), [])
})

test('refuses a loopback or unapproved redirect before fetching it', async t => {
  const dir = temp(t)
  for (const target of ['https://127.0.0.1/fixture', 'https://unapproved.example/fixture']) {
    const visited = []
    await assert.rejects(downloadVerified({ url: official, sha256 }, dir, async input => {
      visited.push(new URL(input).href)
      return Response.redirect(target, 302)
    }))
    assert.deepEqual(visited, [official])
  }
  assert.deepEqual(readdirSync(dir), [])
})

test('an inaccessible or mismatched mirror falls back to a verified direct download', async t => {
  const mirrorPrefix = 'https://mirror.example/github/'
  for (const mirrorResponse of [new Response(null, {status: 503}), new Response('unverified contents')]) {
    const dir = temp(t), visited = [], progress = []
    const file = await downloadVerified({ url: official, sha256 }, dir, async input => {
      const url = new URL(input).href
      visited.push(url)
      return url === official ? new Response(content) : mirrorResponse
    }, { mirrorPrefix, reportProgress: entry => progress.push(entry) })
    assert.deepEqual(visited, [mirrorPrefix + official, official])
    assert.equal(readFileSync(file, 'utf8'), content)
    assert.deepEqual(readdirSync(dir), ['sample'])
    assert.deepEqual(progress.filter(entry => entry.receivedBytes === 0), [
      { kind: 'download', receivedBytes: 0, bytesPerSecond: 0 },
      { kind: 'download', receivedBytes: 0, bytesPerSecond: 0 },
    ])
  }
  const dir = temp(t)
  await assert.rejects(downloadVerified({ url: official, sha256 }, dir, async () => new Response('invalid')), /SHA-256/)
  assert.deepEqual(readdirSync(dir), [])
})

test('raw and TAR fixtures install a nested executable with private permissions', async t => {
  const dir = temp(t), published = join(dir, 'published'), raw = join(dir, 'raw'), archive = join(dir, 'bundle.tar.gz')
  mkdirSync(join(published, 'bin'), { recursive: true })
  writeFileSync(raw, content)
  writeFileSync(join(published, 'bin/app'), content)
  writeFileSync(join(published, 'README'), 'documentation')
  execFileSync('tar', ['--format=ustar', '-czf', archive, '-C', published, '.'])
  for (const [format, file] of [['raw', raw], ['tar.gz', archive]]) {
    const staging = join(dir, 'release-' + format)
    mkdirSync(staging, { mode: 0o700 })
    await installSingleBinary(staging, file, { format, binary: 'bin/app' })
    const entry = releaseCommand(staging, 'single-binary', 'bin/app')
    assert.equal(readFileSync(entry.command, 'utf8'), content)
    assert.equal(statSync(entry.command).mode & 0o777, 0o700)
    assert.equal(existsSync(join(staging, 'README')), format === 'tar.gz')
  }
})

test('validates member paths and refuses a TAR containing a link before writing any entry', async t => {
  assert.equal(binaryArchivePath('./bin/app'), 'bin/app')
  for (const unsafePath of ['../app', 'parent/../app', '/app', 'bin\\app', '.relay-release.json'])
    assert.throws(() => binaryArchivePath(unsafePath), /路径不安全/)
  const dir = temp(t), published = join(dir, 'published'), staging = join(dir, 'staging'), archive = join(dir, 'bundle.tar.gz')
  mkdirSync(published, { mode: 0o700 })
  mkdirSync(staging, { mode: 0o700 })
  writeFileSync(join(published, 'app'), content)
  symlinkSync('app', join(published, 'symlink'))
  linkSync(join(published, 'app'), join(published, 'hardlink'))
  for (const link of ['symlink', 'hardlink']) {
    execFileSync('tar', ['--format=ustar', '-czf', archive, '-C', published, 'app', link])
    await assert.rejects(installSingleBinary(staging, archive, { format: 'tar.gz', binary: 'app' }), /只允许目录和普通文件/)
    assert.deepEqual(readdirSync(staging), [])
  }
})
