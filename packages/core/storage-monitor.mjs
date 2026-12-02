import {Worker} from 'node:worker_threads'
import {join} from 'node:path'
import {storageStatus} from './storage.mjs'

function scanInWorker(root) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./storage-worker.mjs',import.meta.url),{workerData:{root},execArgv:[]})
    let volumes, failure
    worker.once('message',result=>{ volumes=result })
    worker.once('error',error=>{ failure=error })
    worker.once('exit',code=>{
      if (!code && Array.isArray(volumes) && volumes.length) resolve(volumes)
      else reject(failure || new Error('无法读取挂载信息'))
    })
    worker.unref()
  })
}

export function createStorageMonitor({scan=scanInWorker,now=()=>performance.now(),ttlMs=5000,timeoutMs=2500}={}) {
  const records=new WeakMap()

  function start(root,record) {
    let finish
    record.pending=new Promise(resolve=>{ finish=resolve })
    const timeout=setTimeout(()=>finish(false),timeoutMs)
    timeout.unref()

    // The public wait ends at the deadline. Keep the same slot until the
    // actual scan exits, including during a kernel wait on a disconnected NAS.
    Promise.resolve().then(()=>scan(root)).then(volumes=>{
      record.volumes=volumes
      record.fresh=true
    },()=>{
      record.fresh=false
    }).finally(()=>{
      clearTimeout(timeout)
      record.retryAfter=now()+ttlMs
      record.pending=null
      finish(record.fresh)
    })
    return record.pending
  }

  return async function read(store) {
    let record=records.get(store)
    if (!record) {
      record={volumes:null,fresh:false,retryAfter:0,pending:null}
      records.set(store,record)
    }
    let ready=record.fresh
    if (record.pending || now()>=record.retryAfter) ready=await (record.pending ?? start(store.root,record))
    const volumes=record.volumes ?? [{
      id:'system',kind:'system',label:'系统盘 / eMMC',mountPoint:null,browseRoot:join(store.root,'apps'),
      totalBytes:null,freeBytes:null,usedBytes:null,writable:false,
    }]
    const report=storageStatus(store,ready ? volumes : volumes.map(volume=>({...volume,writable:false})))
    return {...report,stale:!ready}
  }
}

export const readStorageStatus=createStorageMonitor()
