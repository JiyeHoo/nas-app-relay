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
