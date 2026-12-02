import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { createTelemetry } from '../packages/core/telemetry.mjs'
import { processIdentity, processStartIdentity } from '../packages/core/atomic-fs.mjs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { handleApi } from '../packages/daemon/api-v1.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'relay-metrics-')), procRoot=join(dir,'proc'), sysRoot=join(dir,'sys')
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  function write(path, value) {
    const dest=join(dir,path)
    mkdirSync(dirname(dest),{recursive:true})
    writeFileSync(dest,value)
  }
  function cpu(user,idle) {
    write('proc/stat','cpu '+user+' 0 0 '+idle+' 0 0 0 0 8 0\ncpu0 1 0 0 1\ncpu1 1 0 0 1\n')
  }
  function process(pid, session, birth, ticks, kb, children='') {
    const stat=Array(20).fill('0')
    stat[0]='S'; stat[2]=stat[3]=session; stat[11]=ticks; stat[19]=birth
    write('proc/'+pid+'/stat',pid+' (worker ) thread) '+stat.join(' '))
    write('proc/'+pid+'/status','Name:\tworker\nVmRSS:\t'+kb+' kB\n')
    write('proc/'+pid+'/task/'+pid+'/children',children)
  }
  cpu(100,900)
  write('proc/sys/kernel/random/boot_id','fixture-boot\n')
  write('proc/meminfo','MemTotal: 8192 kB\nMemAvailable: 2048 kB\n')
  return {procRoot,sysRoot,write,cpu,process}
}

test('CPU and RSS use the verified managed launcher and its worker session; optional sensors degrade', async t=>{
  const f=fixture(t)
  f.process(41,41,100,10,20,'42 43')
  f.process(42,41,125,30,200)
  f.process(43,43,200,1000,900)
  f.write('sys/class/devfreq/ddr/load','97')
  const owners=()=>[{id:'dsh',pid:41,identity:processStartIdentity(41,'fixture-boot.100')},
    {id:'reused',pid:43,identity:processStartIdentity(43,'fixture-boot.150')}]
  let time=0
  const metrics=createTelemetry(owners,{...f,now:()=>time,pause:async ()=>{
    f.cpu(120,980)
    f.process(41,41,100,11,24,'42 43')
    f.process(42,41,125,39,232)
  }})
  const [s,shared]=await Promise.all([metrics(),metrics()])
  assert.equal(shared,s)
  assert.deepEqual(s.cpu,{cores:2,percent:20,tempC:null})
  assert.deepEqual(s.memory,{totalBytes:8192*1024,usedBytes:6144*1024,percent:75})
  assert.equal(s.gpu.available,false)
  assert.ok(s.gpu.loadAvg1m>=0)
  assert.deepEqual(s.apps.dsh,{cpuPercent:20,rssBytes:256*1024})
  assert.equal(s.apps.reused,undefined)
  time=2000
  f.process(41,41,999,250,1000)
  f.cpu(125,995)
  assert.equal((await metrics()).apps.dsh,undefined)
})

test('thermal and GPU sysfs percentages are read from the device; absent /proc still exposes host memory', async t=>{
  const f=fixture(t)
  f.write('sys/class/devfreq/fb000000.gpu/load','27@800000000Hz')
  f.write('sys/class/thermal/thermal_zone0/temp','42300')
  const metrics=createTelemetry(()=>[],{...f,pause:async()=>f.cpu(101,903)})
  const s=await metrics()
  assert.equal(s.cpu.tempC,42.3)
  assert.equal(s.gpu.available,true)
  assert.equal(s.gpu.percent,27)
  assert.equal(s.gpu.name,'GPU')
  const fallback=await createTelemetry(()=>[],{procRoot:join(f.procRoot,'missing'),sysRoot:f.sysRoot,pause:async()=>{}})()
  assert.ok(fallback.memory.totalBytes>0)
  assert.ok(fallback.memory.usedBytes>=0)
  assert.deepEqual(Object.keys(fallback.apps),[])
})

test('telemetry API returns measurements for the live detached process with the recorded Linux identity', {skip:process.platform!=='linux'}, async t=>{
  const child=spawn(process.execPath,['-e',"process.stdout.write('ready');setInterval(()=>{},10000)"],{detached:true,stdio:['ignore','pipe','ignore']})
  const closed=once(child,'close')
  t.after(async()=>{child.kill();await closed})
  await once(child.stdout,'data')
  const owner={id:'owned',pid:child.pid,identity:processIdentity(child.pid)}
  const telemetry=createTelemetry(()=>[owner])
  const {body}=await handleApi({req:{method:'GET'},services:{telemetry},pathname:'/system/telemetry'})
  assert.ok(body.apps.owned.rssBytes>0)
  assert.ok(Number.isFinite(body.apps.owned.cpuPercent))
  assert.deepEqual(Object.keys(body.apps.owned).sort(),['cpuPercent','rssBytes'])
})
