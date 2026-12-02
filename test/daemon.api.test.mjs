import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createStore} from '../packages/core/state-store.mjs';
import {createServer} from '../packages/daemon/server.mjs';
import {createServices, verifyPublished} from '../packages/daemon/services.mjs';
import {createServer as createHttpServer} from 'node:http';

test('REST and SSE enforce per-app exclusion, replay redacted failure, and retry the original task',async t=>{
  const root=mkdtempSync(join(tmpdir(),'relay-http-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=createStore(root);
  let release, attempts=0;
  const barrier=new Promise(resolve=>{release=resolve;});
  const installer={async execute(operation,id,options,stage){
    assert.equal(operation,'install');assert.equal(id,'my-dsh');assert.equal(options.templateId,'dsh');
    stage('preflight','检查设备');
    stage('download','下载正在进行');
    await barrier;
    if (++attempts===1) throw Error('download failed Authorization: Bearer secretFixture');
    stage('start','启动服务');stage('route','检查入口');
  }};
  const services=createServices(store,{installer,supervisor:{close(){}}});
  const server=createServer(store,services);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await services.close();await new Promise(r=>{server.close(r);server.closeAllConnections();});});
  const base='http://127.0.0.1:'+server.address().port+'/api/v1';
  const headers={Origin:store.config().channels.lan.origin,'X-Relay-Bridge-Secret':store.key('internal-bridge'),'Content-Type':'application/json'};
  const post=(path,body={})=>fetch(base+path,{method:'POST',headers,body:JSON.stringify(body)});
  const get=path=>fetch(base+path,{headers});
  assert.equal((await (await get('/templates')).json()).templates[0].id,'dsh');
  const options={appId:'my-dsh'};
  const created=await post('/templates/dsh/install',options);
  assert.equal(created.status,202);
  const {taskId}=await created.json();
  const conflict=await post('/templates/dsh/install',options);
  assert.equal(conflict.status,409);assert.equal((await conflict.json()).taskId,taskId);
  const events=await get('/tasks/'+taskId+'/events');
  assert.match(events.headers.get('content-type'),/text\/event-stream/);
  release();
  const failed=await events.text();
  assert.match(failed,/event: done/);assert.match(failed,/redacted/i);assert.doesNotMatch(failed,/secretFixture/);
  const retry=await post('/tasks/'+taskId+'/retry');
  assert.equal(retry.status,202);assert.equal((await retry.json()).taskId,taskId);
  const done=await (await get('/tasks/'+taskId+'/events')).text();
  assert.match(done,/"status":"succeeded"/);
  const tasks=(await (await get('/tasks')).json()).tasks;
  assert.equal(tasks.length,1);assert.equal(tasks[0].attempts,2);
  assert.deepEqual(tasks[0].stages.map(s=>s.status),Array(4).fill('succeeded'));
  assert.equal(tasks[0].options,undefined);
  assert.equal((await post('/templates/dsh/install',{appId:'../outside'})).status,400);
});

test('route verification waits for the new revision before treating a missing app as an installation failure', async t=>{
  const root=mkdtempSync(join(tmpdir(),'relay-publish-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let probeCount=0, store;
  const gateway=createHttpServer((req,res)=>{
    if (req.url === '/openclaw/console/login') {
      probeCount++;
      res.writeHead(200,{'x-relay-revision':String(store.routes().revision - (probeCount === 1 ? 1 : 0))});
    } else if (req.url === '/openclaw/apps/dsh/') res.writeHead(probeCount > 1 ? 303 : 404);
    else res.writeHead(401);
    res.end();
  });
  gateway.listen(0,'127.0.0.1'); await once(gateway,'listening');
  t.after(()=>new Promise(r=>{gateway.close(r);gateway.closeAllConnections();}));
  const port=gateway.address().port;
  store=createStore(root,{lanOrigin:'http://127.0.0.1:'+port});
  const app={id:'dsh',managementMode:'managed',templateId:'dsh',runtime:{bindHost:'127.0.0.1',port,launchTokenFile:join(root,'token')},
    routing:{slug:'dsh',mountPath:'/openclaw/apps/dsh',authMode:'dsh-token-exchange',stripPrefix:true,
      websocketPaths:['/api/remote.mux'],enabledChannels:{lan:true,mobile:false}}};
  store.update(({apps})=>apps.push(app));
  const revision=store.routes().revision;
  const report=await verifyPublished(store,app);
  assert.ok(probeCount>=2);
  assert.ok(report.steps.every(step=>step.status!=='fail'));
  assert.deepEqual(store.apps()[0].verification.lastRouteCheck,report);
  assert.equal(store.routes().revision,revision);
});

test('external DSH list probes the current listener on each refresh without changing app ownership or routing', async t => {
  const root = mkdtempSync(join(tmpdir(), 'relay-external-status-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const store = createStore(root);
  let reply = 401, reads = 0;
  const upstream = createHttpServer((req, res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/');
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    reads++;
    res.writeHead(reply).end();
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const port = upstream.address().port;
  const closeUpstream = () => new Promise(resolve => upstream.close(resolve));
  t.after(async () => { if (upstream.listening) await closeUpstream(); });
  const app = {id:'dsh', templateId:'dsh', managementMode:'external-readonly', desiredState:'external',
    runtime:{bindHost:'127.0.0.1', port}, routing:{mountPath:'/openclaw/dsh', enabledChannels:{lan:true,mobile:false}}};
  store.update(({apps}) => apps.push(app));
  const routes = store.routes();
  const services = createServices(store);
  const server = createServer(store, services);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await services.close();
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v1/apps';
  async function state() {
    const response = await fetch(url, {headers:{'x-relay-bridge-secret':store.key('internal-bridge')}});
    assert.equal(response.status, 200);
    const {apps:[entry]} = await response.json();
    return [entry.status, entry.process.httpStatus];
  }
  assert.deepEqual(await state(), ['running',401]);
  reply = 503;
  assert.deepEqual(await state(), ['unhealthy',503]);
  reply = 200;
  assert.deepEqual(await state(), ['unhealthy',200]);
  await closeUpstream();
  assert.deepEqual(await state(), ['stopped',null]);
  reply = 401;
  upstream.listen(port,'127.0.0.1');
  await once(upstream,'listening');
  assert.deepEqual(await state(), ['running',401]);
  assert.equal(reads, 4);
  assert.deepEqual(store.apps(), [app]);
  assert.deepEqual(store.routes(), routes);
});
