import { readFile, readdir } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'
import { processStartIdentity } from './atomic-fs.mjs'

const read = path => readFile(path, 'utf8').catch(() => '')
const entries = path => readdir(path).catch(() => [])
const rounded = value => Math.round(value * 10) / 10
const percent = (part, total) => total > 0 ? rounded(Math.max(0, Math.min(100, 100 * part / total))) : null

function cpuTimes(raw) {
  const row = /^cpu\s+([^\n]+)/m.exec(raw)
  if (!row) {
    const cores = os.cpus()
    return {cores:cores.length, total:cores.reduce((n,c) => n + Object.values(c.times).reduce((a,b)=>a+b,0),0),
      idle:cores.reduce((n,c) => n + c.times.idle,0), native:false}
  }
  // guest and guest_nice are already counted in user and nice.
  const ticks = row[1].trim().split(/\s+/).slice(0,8).map(Number)
  return {cores:raw.match(/^cpu\d+\s/gm)?.length || os.cpus().length,
    total:ticks.reduce((a,b)=>a+b,0), idle:ticks[3] + (ticks[4] || 0), native:true}
}

function memory(raw) {
  const kb = field => Number(new RegExp('^' + field + ':\\s+(\\d+)\\s+kB','m').exec(raw)?.[1]) * 1024
  let totalBytes = kb('MemTotal'), freeBytes = kb('MemAvailable')
  if (!Number.isFinite(freeBytes) || !(totalBytes > 0)) { totalBytes = os.totalmem(); freeBytes = os.freemem() }
  const usedBytes = Math.max(0,totalBytes-freeBytes)
  return {totalBytes,usedBytes,percent:percent(usedBytes,totalBytes)}
}

async function gpuLoad(sysRoot) {
  const loadAvg1m = Math.max(0, os.loadavg()[0])
  for (const [base, filenames] of [
    ['class/devfreq',['load','utilisation']], ['devices/platform',['utilisation','gpu_busy_percent']],
    ['class/drm',['device/gpu_busy_percent']],
  ]) {
    const dir = join(sysRoot,base)
    for (const name of await entries(dir)) {
      if (base === 'class/drm' ? !/^card\d+$/.test(name) : !/gpu|mali|panfrost|npu/i.test(name)) continue
      for (const file of filenames) {
        const raw = (await read(join(dir,name,file))).trim()
        const match = /^(\d+(?:\.\d+)?)\s*%?(?:\s*@.*)?$/.exec(raw)
        if (match && Number(match[1]) <= 100) return {available:true,name:/npu/i.test(name)?'NPU':'GPU',percent:Number(match[1]),loadAvg1m}
      }
    }
  }
  return {available:false,name:null,percent:null,loadAvg1m}
}

function processStat(raw) {
  const end = raw.lastIndexOf(') ')
  if (end < 0) return null
  const fields = raw.slice(end+2).trim().split(/\s+/)
  if (['Z','X'].includes(fields[0]) || !/^\d+$/.test(fields[19])) return null
  const ticks = Number(fields[11]) + Number(fields[12])
  return Number.isSafeInteger(ticks) ? {start:fields[19],session:Number(fields[3]),ticks} : null
}

async function appProcesses(procRoot, owner, boot) {
  if (!boot || !Number.isSafeInteger(owner?.pid) || owner.pid <= 0 || !owner.identity) return null
  const rootFile = join(procRoot,String(owner.pid),'stat')
  const owned = stat => stat?.session === owner.pid && processStartIdentity(owner.pid,boot + '.' + stat.start) === owner.identity
  if (!owned(processStat(await read(rootFile)))) return null
  // The supervisor forks a detached launcher. Include its actual DSH runtime
  // and children, but never adopt a process based on a persisted pid file.
  const pids = [owner.pid], seen = new Set(), members = new Map()
  let rssBytes = 0
  while (pids.length) {
    const pid = pids.pop()
    if (seen.has(pid)) continue
    seen.add(pid)
    const dir = join(procRoot,String(pid))
    const before = processStat(await read(join(dir,'stat')))
    if (before?.session !== owner.pid) continue
    const [status, threads] = await Promise.all([read(join(dir,'status')), entries(join(dir,'task'))])
    const children = await Promise.all(threads.filter(t => /^\d+$/.test(t)).map(t => read(join(dir,'task',t,'children'))))
    const after = processStat(await read(join(dir,'stat')))
    if (after?.start !== before.start || after.session !== owner.pid) continue
    const kb = /^VmRSS:\s+(\d+)\s+kB/m.exec(status)
    if (!kb) return null
    rssBytes += Number(kb[1]) * 1024
    members.set(pid + '/' + before.start,after.ticks)
    for (const row of children) for (const child of row.trim().split(/\s+/)) if (/^[1-9]\d*$/.test(child)) pids.push(Number(child))
  }
  return members.size && owned(processStat(await read(rootFile))) ? {identity:owner.identity,members,rssBytes} : null
}

export function createTelemetry(listOwners, {procRoot='/proc',sysRoot='/sys',pause=sleep,now=()=>performance.now()} = {}) {
  let previous, cached, pending
  async function capture() {
    const [raw, boot] = await Promise.all([read(join(procRoot,'stat')),read(join(procRoot,'sys/kernel/random/boot_id'))])
    const apps = new Map()
    await Promise.all(listOwners().map(async ({id,...owner}) => {
      const data = await appProcesses(procRoot,owner,boot.trim())
      if (data) apps.set(id,data)
    }))
    return {cpu:cpuTimes(raw),apps,time:now()}
  }
  async function sample() {
    if (!previous || now()-previous.time > 10_000) { previous = await capture(); await pause(150) }
    const [next, mem, temperature, gpu] = await Promise.all([
      capture(),read(join(procRoot,'meminfo')),read(join(sysRoot,'class/thermal/thermal_zone0/temp')),gpuLoad(sysRoot),
    ])
    const total = next.cpu.total-previous.cpu.total, idle = next.cpu.idle-previous.cpu.idle
    const temp = temperature.trim() ? Number(temperature)/1000 : NaN
    const cpu = {percent:next.cpu.native === previous.cpu.native && idle >= 0 ? percent(total-idle,total) : null,
      cores:next.cpu.cores,tempC:Number.isFinite(temp) && temp >= -40 && temp <= 180 ? rounded(temp) : null}
    const currentOwners = new Map(listOwners().map(owner=>[owner.id,owner.identity]))
    const apps = Object.create(null)
    for (const [id,data] of next.apps) {
      if (currentOwners.get(id) !== data.identity) continue
      const old = previous.apps.get(id)
      let cpuPercent = null
      if (old?.identity === data.identity && next.cpu.native && previous.cpu.native && total > 0) {
        let ticks = 0
        for (const [key,value] of data.members) if (old.members.has(key)) ticks += Math.max(0,value-old.members.get(key))
        cpuPercent = rounded(Math.min(total,ticks) * next.cpu.cores * 100 / total)
      }
      apps[id] = {cpuPercent,rssBytes:data.rssBytes}
    }
    previous = next
    cached = {cpu,memory:memory(mem),gpu,apps}
    return cached
  }
  return () => {
    if (pending) return pending
    if (cached && now()-previous.time < 500) return Promise.resolve(cached)
    pending = sample().finally(() => { pending = undefined })
    return pending
  }
}
