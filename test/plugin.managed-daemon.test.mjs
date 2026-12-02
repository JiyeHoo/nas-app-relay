import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createServer as tcpServer, connect } from 'node:net'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { createStore } from '../packages/core/state-store.mjs'
import { managedDaemon } from '../packages/plugin/managed-daemon.mjs'

const managerUrl = new URL('../packages/plugin/managed-daemon.mjs', import.meta.url)
const mainUrl = new URL('../packages/daemon/main.mjs', import.meta.url)

async function until(predicate, message, timeout = 6000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate()) return
    await wait(20)
  }
  assert.fail(message)
}
async function listen(server) {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return server.address().port
}
async function freePort() {
  const reservation = tcpServer()
  const port = await listen(reservation)
  await new Promise(resolve=>reservation.close(resolve))
  return port
}
async function fixture(t, suppliedPort) {
  const root = mkdtempSync(join(tmpdir(),'relay-managed-daemon-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const port = suppliedPort ?? await freePort()
  const store = createStore(root,{port})
  function script(name, source) {
    const path=join(root,name+'.mjs')
    writeFileSync(path,source,{mode:0o600})
    return path
  }
  return {root,port,store,script}
}
function reachable(port) {
  return new Promise(resolve=>{
    const socket=connect({host:'127.0.0.1',port})
    socket.setTimeout(1000)
    socket.once('timeout',()=>{socket.destroy();resolve(false)})
    socket.once('error',()=>resolve(false))
    socket.once('connect',()=>{socket.destroy();resolve(true)})
  })
}
function startFake(f, source, opts={}) {
  return managedDaemon(f.root,{
    daemonFile:f.script('child',source), backoffMs:[30,60], readyTimeoutMs:2000,stopTimeoutMs:1000,...opts,
  })
}

test('real fork waits for relay-ready, omits Gateway credentials and starts only one child',async t=>{
  const f=await fixture(t)
  const envLog=join(f.root,'child.json')
  const readyGate=join(f.root,'allow-ready')
  const mounts = '/mnt/example-one,/mnt/example-two'
  const fixtureEnv = {
    OPENCLAW_GATEWAY_TOKEN: 'synthetic-token-for-environment-test',
    NAS_RELAY_DATA_MOUNTS: mounts,
    NAS_RELAY_MOCK_MOUNTS: '/unused/mock-mounts',
  }
  const original = new Map(Object.keys(fixtureEnv).map(name=>[name,process.env[name]]))
  Object.assign(process.env,fixtureEnv)
  t.after(()=>{
    for (const [name,value] of original) {
      if (value===undefined) delete process.env[name]
      else process.env[name]=value
    }
  })
  const controller=startFake(f,`
    import { existsSync, renameSync, writeFileSync } from 'node:fs'
    writeFileSync(${JSON.stringify(envLog + '.tmp')},JSON.stringify({pid:process.pid,root:process.env.NAS_RELAY_ROOT,
      mounts:process.env.NAS_RELAY_DATA_MOUNTS, hasMockMounts:Object.hasOwn(process.env,'NAS_RELAY_MOCK_MOUNTS'),
      hasGatewayToken:Object.hasOwn(process.env,'OPENCLAW_GATEWAY_TOKEN'),hasPath:!!process.env.PATH}),{flag:'wx'})
    renameSync(${JSON.stringify(envLog + '.tmp')},${JSON.stringify(envLog)})
    process.on('message', message => { if(message?.type==='relay-stop') process.exit(0) })
    process.on('SIGTERM',()=>process.exit(0))
    const ready=setInterval(()=>{
      if (existsSync(${JSON.stringify(readyGate)})) {
        clearInterval(ready)
        process.send({type:'relay-ready'})
      }
    },15)
  `)
  try {
    assert.equal(controller.status(),'idle')
    await controller.start()
    await until(()=>existsSync(envLog),'child never started')
    assert.equal(controller.status(),'starting')
    const first=JSON.parse(readFileSync(envLog,'utf8'))
    assert.deepEqual({root:first.root,token:first.hasGatewayToken,path:first.hasPath},{root:f.root,token:false,path:true})
    assert.equal(first.mounts,mounts)
    assert.equal(first.hasMockMounts,false)
    writeFileSync(readyGate,'ready')
    await until(()=>controller.status()==='ready','IPC readiness was not observed')
    await controller.start()
    assert.equal(JSON.parse(readFileSync(envLog,'utf8')).pid,first.pid)
    await controller.stop()
    assert.equal(controller.status(),'stopped')
    await until(()=>{
      try {process.kill(first.pid,0);return false} catch(error){return error.code==='ESRCH'}
    },'owned child survived stop')
  } finally { await controller.stop() }
})

test('occupied external listener keeps ownership and receives no bridge credential',async t=>{
  const bytes=[]
  const server=tcpServer(socket=>{
    socket.on('data',chunk=>bytes.push(chunk))
    socket.on('error',()=>socket.destroy())
    socket.end()
  })
  const port=await listen(server)
  try {
    const f=await fixture(t,port)
    const marker=join(f.root,'unexpected')
    const controller=startFake(f,`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(marker)},'1')`)
    try {
      await controller.start()
      await until(()=>controller.status()==='external','external listener was not recognized')
      await controller.stop()
      assert.equal(await reachable(port),true)
      assert.equal(existsSync(marker),false)
      assert.equal(Buffer.concat(bytes).length,0)
    } finally { await controller.stop() }
  } finally { await new Promise(resolve=>server.close(resolve)) }
})

test('a repeatedly failing daemon exhausts its bounded retry budget',async t=>{
  const f=await fixture(t)
  const marker=join(f.root,'launches')
  const controller=startFake(f,`
    import {appendFileSync} from 'node:fs'
    appendFileSync(${JSON.stringify(marker)},'attempt\\n')
    process.exitCode = 17
  `)
  try {
    await controller.start()
    await until(()=>existsSync(marker) && readFileSync(marker,'utf8').trim().split('\n').length >= 3 &&
      controller.status()==='failed','unrecoverable launches did not exhaust both retries')
    const launches=readFileSync(marker,'utf8')
    const count=launches.trimEnd().split('\n').length
    assert.ok(count > 1 && count <= 3,'expected first attempt plus at most two retries')
    await wait(180)
    assert.equal(readFileSync(marker,'utf8'),launches)
  } finally { await controller.stop() }
})

test('readiness deadline reaps a child which never becomes ready',async t=>{
  const f=await fixture(t)
  const marker=join(f.root,'stalled-pids')
  const controller=startFake(f,`
    import {appendFileSync} from 'node:fs'
    appendFileSync(${JSON.stringify(marker)},String(process.pid)+'\\n')
    process.on('SIGTERM',()=>{})
    setInterval(()=>{},1000)
  `,{backoffMs:[20],readyTimeoutMs:350,stopTimeoutMs:150})
  try {
    await controller.start()
    await until(()=>existsSync(marker) && readFileSync(marker,'utf8').trim().split('\n').length >= 2 &&
      controller.status()==='failed','readiness deadline did not stop a stalled child')
    await controller.stop()
    const pids=readFileSync(marker,'utf8').trim().split('\n').map(Number)
    for (const pid of pids) {
      await until(()=>{
        try {process.kill(pid,0);return false} catch(error){return error.code==='ESRCH'}
      },'stalled child was not reaped')
    }
  } finally { await controller.stop() }
})

test('real daemon closes its listener after the owning gateway disappears',async t=>{
  const f=await fixture(t)
  const pidFile=join(f.root,'owned-pid')
  const exited=join(f.root,'daemon-exited')
  const daemonFile=f.script('actual-daemon',`
    import {writeFileSync} from 'node:fs'
    writeFileSync(${JSON.stringify(pidFile)},String(process.pid))
    process.once('exit',()=>writeFileSync(${JSON.stringify(exited)},'yes'))
    await import(${JSON.stringify(mainUrl.href)})
  `)
  const gatewayFile=f.script('gateway',`
    import {managedDaemon} from ${JSON.stringify(managerUrl.href)}
    const controller=managedDaemon(${JSON.stringify(f.root)},{daemonFile:${JSON.stringify(daemonFile)},readyTimeoutMs:3000})
    await controller.start()
    setInterval(()=>{},2000)
  `)
  const gateway=fork(gatewayFile,[],{stdio:['ignore','ignore','ignore','ipc'],
    env:{PATH:process.env.PATH,HOME:f.root,NAS_RELAY_ROOT:f.root},execArgv:[]})
  const gatewayExit=once(gateway,'exit')
  try {
    let health
    await until(async ()=>{
      try {
        const response=await fetch('http://127.0.0.1:'+f.port+'/api/v1/apps',{
          headers:{'X-Relay-Bridge-Secret':f.store.key('internal-bridge')},signal:AbortSignal.timeout(500),
        })
        if (!response.ok) { await response.body.cancel(); return false }
        health=await response.json()
        return Array.isArray(health.apps)
      } catch { return false }
    },'real daemon did not serve its authenticated API')
    assert.deepEqual(health.apps,[])
    gateway.kill('SIGKILL')
    await gatewayExit
    await until(()=>existsSync(exited),'daemon survived the loss of its IPC parent')
    assert.equal(await reachable(f.port),false)
  } finally {
    if (gateway.exitCode===null && gateway.signalCode===null) gateway.kill('SIGKILL')
    await gatewayExit
    if (!existsSync(exited) && existsSync(pidFile)) {
      // The pid comes exclusively from this test's isolated wrapper.
      try { process.kill(Number(readFileSync(pidFile,'utf8')),'SIGTERM') }
      catch (err) { if (err.code!=='ESRCH') throw err }
      await until(()=>existsSync(exited) || !existsSync(pidFile),'failed to clean up isolated daemon')
    }
  }
})
