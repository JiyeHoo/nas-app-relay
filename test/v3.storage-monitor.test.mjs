import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as nextTurn,setTimeout as delay} from 'node:timers/promises'
import {createStore} from '../packages/core/state-store.mjs'
import {createStorageMonitor} from '../packages/core/storage-monitor.mjs'

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'nas-storage-monitor-'))
  t.after(()=>rmSync(root,{force:true,recursive:true}))
  const store=createStore(root)
  const share=join(root,'fixture-share')
  const hdd={id:'a'.repeat(24),kind:'hdd',label:'共享卷',mountPoint:share,browseRoot:share,
    writable:true,totalBytes:100e9,freeBytes:80e9,usedBytes:20e9}
  return {store,hdd}
}

test('冷启动超时保持只读，并发和后续请求复用同一个慢扫描，晚到结果恢复可写状态',async t=>{
  const {store,hdd}=fixture(t)
  let finish,calls=0
  const read=createStorageMonitor({timeoutMs:10,scan:()=>{
    calls++
    return new Promise(resolve=>{finish=resolve})
  }})
  const first=read(store),other=read(store)
  await delay(30)
  for (const result of await Promise.all([first,other,read(store)])) {
    assert.equal(result.stale,true)
    assert.equal(result.defaultAvailable,false)
    assert.equal(result.volumes.length,1)
    assert.equal(result.volumes[0].kind,'system')
    assert.equal(result.volumes[0].totalBytes,null)
    assert.equal(result.volumes[0].writable,false)
  }
  assert.equal(store.config().storage,undefined)
  assert.equal(calls,1)
  finish([hdd])
  await nextTurn()
  const fresh=await read(store)
  assert.equal(fresh.stale,false)
  assert.equal(fresh.defaultAvailable,true)
  assert.equal(fresh.defaultDataRoot,join(hdd.mountPoint,'NAS应用数据'))
  assert.equal(fresh.volumes[0].isDefault,true)
  assert.equal(calls,1)
})

test('过期缓存保留上次容量，失败后限频，下一次成功扫描替换旧数据',async t=>{
  const {store,hdd}=fixture(t)
  let time=100,calls=0
  const read=createStorageMonitor({now:()=>time,ttlMs:50,scan:async()=>{
    if (++calls===2) throw new Error('挂载点暂时不可读')
    return [{...hdd,freeBytes:calls===1?80e9:75e9}]
  }})
  assert.equal((await read(store)).stale,false)
  time+=55
  const stale=await read(store)
  assert.equal(stale.stale,true)
  assert.equal(stale.volumes[0].freeBytes,80e9)
  assert.equal(stale.volumes[0].writable,false)
  assert.equal(stale.defaultAvailable,false)
  assert.equal(stale.defaultVolumeId,hdd.id)
  assert.equal((await read(store)).stale,true)
  assert.equal(calls,2)
  time+=55
  const fresh=await read(store)
  assert.equal(fresh.stale,false)
  assert.equal(fresh.volumes[0].freeBytes,75e9)
  assert.equal(fresh.volumes[0].writable,true)
  assert.equal(calls,3)
})
