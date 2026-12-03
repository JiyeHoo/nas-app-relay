import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createStore} from '../packages/core/state-store.mjs';
import {writeJson} from '../packages/core/atomic-fs.mjs';
import {TaskRunner} from '../packages/core/task-runner.mjs';

test('recovery releases a previous daemon lock even when the container reuses its PID',t=>{
  const root=mkdtempSync(join(tmpdir(),'relay-recover-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=createStore(root);
  const runner=new TaskRunner(store,async()=>{});
  const id=randomUUID(), appId='dsh';
  writeJson(runner.path(id),{id,appId,operation:'install',options:{},status:'running',stage:'download',
    stages:[{id:'download',status:'running'}],createdAt:new Date().toISOString()});
  writeJson(runner.lockPath(appId),{pid:process.pid,session:randomUUID(),taskId:id});
  runner.recover();
  assert.equal(runner.get(id).status,'failed');
  assert.equal(runner.currentLock(appId),null);
});

test('interrupted cleanup can retry after deregistration, but cannot touch a replacement instance',async t=>{
  const root=mkdtempSync(join(tmpdir(),'relay-uninstall-retry-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=createStore(root), id=randomUUID(), appId='dsh';
  let cleaned=false;
  const runner=new TaskRunner(store,async (op,id,options,stage)=>{
    assert.equal(options.instanceCreatedAt,'original');
    stage('route','清理原实例'); cleaned=true;
  },{canResumeUninstall:(_id,stamp)=>stamp==='original'});
  writeJson(runner.path(id),{id,appId,operation:'uninstall',options:{},status:'failed',stage:'route',attempts:1,
    stages:[{id:'route',status:'failed'}],instanceCreatedAt:'original',createdAt:new Date().toISOString()});
  store.update(({apps})=>apps.push({id:appId,managementMode:'external-readonly',createdAt:'replacement'}));
  assert.throws(()=>runner.retry(id),{code:'INSTANCE_CHANGED'});
  store.update(({apps})=>apps.splice(0));
  assert.equal(runner.retry(id).taskId,id);
  await runner.close();
  assert.equal(cleaned,true);
  assert.equal(runner.get(id).status,'succeeded');
});

test('queued tasks cancel before execution, and applying a release closes cancellation', async t => {
  const root=mkdtempSync(join(tmpdir(),'relay-task-cancel-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const committing=Promise.withResolvers(), complete=Promise.withResolvers();
  const runner=new TaskRunner(createStore(root),async (_op,id,_options,stage,context)=>{
    assert.equal(id,'second');
    stage('start');
    context.beginCommit();
    committing.resolve();
    await complete.promise;
  });
  const first=runner.run('install','first').taskId;
  assert.equal(runner.get(first).cancellable,true);
  assert.equal(runner.cancel(first).status,'cancelling');
  const second=runner.run('install','second').taskId;
  await committing.promise;
  try {
    assert.equal(runner.get(first).status,'cancelled');
    assert.equal(runner.cancel(first).status,'cancelled');
    assert.equal(runner.get(second).cancellable,false);
    assert.throws(()=>runner.cancel(second),{code:'TASK_NOT_CANCELLABLE'});
  } finally { complete.resolve(); await runner.close(); }
  assert.equal(runner.get(second).status,'succeeded');
});

test('cancelling keeps the lock until cleanup and does not conceal cleanup failure', async t => {
  const root=mkdtempSync(join(tmpdir(),'relay-task-abort-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const started=Promise.withResolvers(), cleanup=Promise.withResolvers();
  const runner=new TaskRunner(createStore(root),async (_op,_id,_options,stage,context)=>{
    stage('download');
    context.reportProgress({kind:'download',receivedBytes:50,totalBytes:100});
    const aborted=new Promise(resolve=>context.signal.addEventListener('abort',resolve,{once:true}));
    started.resolve();
    await aborted;
    await cleanup.promise;
    throw new Error('临时文件清理失败');
  });
  const id=runner.run('upgrade','app').taskId;
  await started.promise;
  try {
    assert.deepEqual(runner.get(id).progress,{kind:'download',receivedBytes:50,totalBytes:100});
    assert.equal(runner.cancel(id).status,'cancelling');
    assert.throws(()=>runner.run('upgrade','app'),{code:'APP_BUSY'});
  } finally { cleanup.resolve(); await runner.close(); }
  assert.equal(runner.get(id).status,'failed');
  assert.equal(runner.get(id).message,'临时文件清理失败');
  assert.equal(runner.get(id).progress,undefined);
  assert.equal(runner.currentLock('app'),null);
});
