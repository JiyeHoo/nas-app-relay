import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer as httpServer} from 'node:http';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {createStore} from '../packages/core/state-store.mjs';
import {createServer} from '../packages/daemon/server.mjs';
import {createServices} from '../packages/daemon/services.mjs';
import plugin from '../packages/plugin/index.js';

const consoleApi = '/openclaw/console/api/v1';
const mount = '/openclaw/apps/family-files';
const registry = 'https://raw.githubusercontent.com/JiyeHoo/nas-app-store/main/index.json';

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

function fixtures() {
  const template = JSON.parse(readFileSync(new URL('../store-template/apps/filebrowser/manifest.json', import.meta.url)));
  template.runtime.argsTemplate = ['{{BIND_HOST}}','{{PORT}}','{{MOUNT_PATH}}','{{WORKSPACE_DIR}}'];
  template.runtime.readiness.timeoutMs = 1200;
  const artifacts = new Map();
  template.defaultVersion = '1.0.0';
  template.versions = ['1.0.0','2.0.0','3.0.0'].map(version => {
    const bytes = `#!${process.execPath}
const http = require('node:http');
const fs = require('node:fs');
const {join} = require('node:path');
const [host, port, mount, workspace] = process.argv.slice(2);
http.createServer((req, res) => {
  if (req.url !== mount + '/') return res.writeHead(404).end();
  const note = join(workspace, 'keep.txt');
  res.writeHead(${version === '3.0.0' ? 503 : 200}, {'Content-Type':'text/plain'});
  res.end(${JSON.stringify(version)} + ':' + (fs.existsSync(note) ? fs.readFileSync(note,'utf8') : ''));
}).listen(Number(port), host);
`;
    const url = 'https://github.com/test/store-fixture/releases/download/v' + version + '/fixture';
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    artifacts.set(url, bytes);
    const strategy = {type:'single-binary',format:'raw',binary:'bin/fixture',url,sha256};
    return {version,strategies:[strategy]};
  });
  return {template,artifacts};
}

test('remote single-binary API lifecycle uses the gateway, handles offline artifacts and keeps HDD data', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(),'relay-generic-lifecycle-')));
  const hdd = join(base,'data-disk');
  const disk = join(base,'system-disk');
  for (const dir of [hdd,disk]) mkdirSync(dir);
  const mounts = join(base,'mounts');
  writeFileSync(mounts,`/dev/system ${disk} ext4 rw 0 0\n/dev/data ${hdd} ext4 rw 0 0\n`);
  const previous = {mounts:process.env.NAS_RELAY_MOCK_MOUNTS,data:process.env.NAS_RELAY_DATA_MOUNTS};
  process.env.NAS_RELAY_MOCK_MOUNTS = mounts;
  process.env.NAS_RELAY_DATA_MOUNTS = hdd;
  const {template,artifacts} = fixtures();
  let publishedReleaseCount = 2;
  let stallArtifact = false, streamCancelled = false;
  const requests = [];
  const routes = [];
  let pluginService;
  const gateway = httpServer(async (req,res) => {
    const route = routes.find(item => req.url === item.path || req.url.startsWith(item.path + '/'));
    if (!route) return res.writeHead(404).end();
    if (route.auth === 'gateway' && req.headers.authorization !== 'Bearer fixture-owner')
      return res.writeHead(401).end();
    await route.handler(req,res);
  });
  const origin = 'http://127.0.0.1:' + await listen(gateway);
  const root = join(disk,'relay');
  const store = createStore(root,{lanOrigin:origin});
  const services = createServices(store,{
    fetchCatalog:async url=>{
      assert.equal(String(url),registry);
      return Response.json({schemaVersion:1,apps:[{...template,versions:template.versions.slice(0,publishedReleaseCount)}]},
        {headers:{ETag:'"fixtures-'+publishedReleaseCount+'"'}});
    },
    fetchArtifact:async url=>{
      const key = String(url);
      requests.push(key);
      assert.ok(artifacts.has(key));
      if (stallArtifact) {
        const bytes = Buffer.from(artifacts.get(key));
        let timeout;
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.subarray(0,100));
            timeout = setTimeout(() => controller.error(new Error('test transfer timed out')), 4000);
          },
          cancel() { clearTimeout(timeout); streamCancelled = true; },
        });
        return new Response(stream,{headers:{'Content-Length':String(bytes.length)}});
      }
      return new Response(artifacts.get(key));
    },
  });
  const daemon = createServer(store,services);
  t.after(async () => {
    await pluginService?.stop();
    await services.close();
    for (const server of [gateway,daemon]) {
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve=>server.close(resolve));
    }
    for (const [key,value] of [['NAS_RELAY_MOCK_MOUNTS',previous.mounts],['NAS_RELAY_DATA_MOUNTS',previous.data]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key]=value;
    }
    rmSync(base,{recursive:true,force:true});
  });
  const daemonPort = await listen(daemon);
  const portProbe = httpServer();
  const appPort = await listen(portProbe);
  await new Promise(resolve=>portProbe.close(resolve));
  store.update(({config})=>{
    config.daemon.port=daemonPort;
    config.portRange={min:appPort,max:appPort};
  });
  plugin.register({pluginConfig:{relayRoot:root},registerHttpRoute:route=>routes.push(route),
    registerService:service=>{pluginService=service;}});
  const send = (path,options={}) => fetch(origin + path,{redirect:'manual',...options});
  async function login(path) {
    const reply = await send('/openclaw/relay-auth/' + path,{
      method:'POST',headers:{Origin:origin,Authorization:'Bearer fixture-owner'},
    });
    assert.equal(reply.status,204);
    return reply.headers.get('set-cookie').split(';')[0];
  }
  const consoleCookie = await login('console-login');
  async function api(path,method='GET',body) {
    const reply = await send(consoleApi + path,{
      method,headers:{Origin:origin,Cookie:consoleCookie,'Content-Type':'application/json'},
      body:body === undefined ? undefined : JSON.stringify(body),
    });
    return {status:reply.status,data:await reply.json()};
  }
  async function task(path,method,body,state='succeeded') {
    const reply = await api(path,method,body);
    assert.equal(reply.status,202,JSON.stringify(reply.data));
    const events = await send(consoleApi + '/tasks/' + reply.data.taskId + '/events',{headers:{Cookie:consoleCookie}});
    assert.equal(events.status,200);
    await events.text();
    const done = (await api('/tasks/' + reply.data.taskId)).data;
    assert.equal(done.status,state,JSON.stringify(done));
    return done;
  }
  async function front(version, cookie, note='retained') {
    const reply = await send(mount + '/', {headers:{Cookie:cookie}});
    assert.equal(reply.status,200);
    assert.equal(await reply.text(),version + ':' + note);
  }
  async function published() {
    for (let attempt = 0; attempt < 30; attempt++) {
      const reply = await send('/openclaw/console/login');
      await reply.body.cancel();
      if (reply.headers.get('x-relay-revision') === String(store.routes().revision)) return;
      await wait(30);
    }
    assert.fail('gateway did not load latest revision');
  }

  assert.equal((await api('/templates')).data.store.sourceStatus,'builtin-only');
  const refreshed = await api('/templates/refresh','POST',{});
  assert.equal(refreshed.status,200);
  assert.equal(refreshed.data.added,1);
  assert.equal(refreshed.data.store.sourceStatus,'synced');
  assert.equal((await api('/templates')).data.store.sourceStatus,'cached');
  const first = template.versions[0].strategies[0];
  const sourcePath = join(base,'offline-fixture');
  writeFileSync(sourcePath,artifacts.get(first.url));
  const imported = await api('/artifacts/import','POST',{templateId:template.id,version:'1.0.0',strategy:first.type,sourcePath});
  assert.equal(imported.status,200,JSON.stringify(imported.data));
  assert.equal(imported.data.sha256,first.sha256);
  await task('/templates/filebrowser/install','POST',{appId:'family-files',strategy:'single-binary',dataRoot:hdd});
  const installed = store.apps()[0];
  assert.equal(installed.runtime.wrapper,'generic-process');
  assert.equal(installed.runtime.launchTokenFile,undefined);
  assert.ok(installed.runtime.workspaceDir.startsWith(hdd + '/'));
  assert.equal(requests.length,0);
  assert.equal((await send(mount + '/')).status,401);
  const appCookie = await login('connect/family-files');
  writeFileSync(join(installed.runtime.workspaceDir,'keep.txt'),'retained');
  await front('1.0.0',appCookie);
  const currentPid = (await api('/apps')).data.apps[0].process.pid;
  assert.equal((await api('/routes/family-files','PATCH',{enabledChannels:{mobile:true}})).status,200);
  assert.equal((await api('/apps')).data.apps[0].process.pid,currentPid);

  const upgrade = '/apps/family-files/upgrade';
  assert.deepEqual((await api('/apps')).data.apps[0].storeUpdate,{version:'2.0.0'});
  const stale = await api(upgrade,'POST',{version:'2.0.0',fromVersion:'0.9.0'});
  assert.equal(stale.status,409);
  assert.equal(stale.data.code,'APP_VERSION_CHANGED');
  const unpublished = await api(upgrade,'POST',{version:'3.0.0',fromVersion:'1.0.0'});
  assert.equal(unpublished.status,409);
  assert.equal(unpublished.data.code,'STORE_UPDATE_CHANGED');

  stallArtifact = true;
  const started = await api(upgrade,'POST',{version:'2.0.0',fromVersion:'1.0.0'});
  assert.equal(started.status,202);
  const interruptedPath = '/tasks/' + started.data.taskId;
  let downloading;
  for (let attempt=0; attempt<50; attempt++) {
    downloading = (await api(interruptedPath)).data;
    if (downloading.progress?.receivedBytes > 0) break;
    await wait(25);
  }
  assert.equal(downloading.cancellable,true);
  const {bytesPerSecond,...progress} = downloading.progress;
  assert.ok(Number.isSafeInteger(bytesPerSecond) && bytesPerSecond >= 0);
  assert.deepEqual(progress,{kind:'download',receivedBytes:100,
    totalBytes:Buffer.byteLength(artifacts.get(template.versions[1].strategies[0].url))});
  const cancel = await api(interruptedPath+'/cancel','POST');
  assert.equal(cancel.status,200);
  assert.equal(cancel.data.status,'cancelling');
  await Promise.all(services.runner.pending);
  const cancelled = (await api(interruptedPath)).data;
  assert.equal(cancelled.status,'cancelled',cancelled.message);
  assert.equal(streamCancelled,true);
  assert.deepEqual(readdirSync(join(store.paths.apps,'family-files','releases')),['1.0.0']);
  await front('1.0.0',appCookie);
  assert.equal((await api('/apps')).data.apps[0].process.pid,currentPid);
  stallArtifact = false;

  await task(upgrade,'POST',{version:'2.0.0',fromVersion:'1.0.0'});
  await front('2.0.0',appCookie);
  assert.equal((await api('/apps')).data.apps[0].storeUpdate,undefined);
  publishedReleaseCount=3;
  assert.equal((await api('/apps')).data.apps[0].storeUpdate,undefined);
  assert.equal((await api('/templates/refresh','POST',{})).status,200);
  assert.deepEqual((await api('/apps')).data.apps[0].storeUpdate,{version:'3.0.0'});
  const failed = await task(upgrade,'POST',{version:'3.0.0',fromVersion:'2.0.0'},'failed');
  assert.match(failed.message,/已恢复/);
  await front('2.0.0',appCookie);
  assert.equal(requests.length,3);

  const before = store.routes().revision;
  const settings = await api('/system/config','PATCH',{store:{registryUrl:'https://raw.githubusercontent.com/test/fork/main/index.json'}});
  assert.equal(settings.status,200);
  assert.equal(store.routes().revision,before);
  assert.equal((await api('/templates')).data.templates.some(app=>app.id===template.id),false);
  const retryPath='/tasks/'+failed.id+'/retry';
  const unavailableRetry=await api(retryPath,'POST',{});
  assert.equal(unavailableRetry.status,409);
  assert.equal(unavailableRetry.data.code,'STORE_UPDATE_CHANGED');
  await task('/apps/family-files/rollback','POST',{});
  await front('1.0.0',appCookie);
  const staleRetry=await api(retryPath,'POST',{});
  assert.equal(staleRetry.status,409);
  assert.equal(staleRetry.data.code,'APP_VERSION_CHANGED');
  const destination = join(hdd,'migrated');
  mkdirSync(destination);
  await task('/apps/family-files/storage','PATCH',{dataRoot:destination,confirmRestart:true,background:true});
  const relocated = store.apps()[0].runtime.workspaceDir;
  assert.ok(relocated.startsWith(destination + '/'));
  await front('1.0.0',appCookie);
  await task('/apps/family-files','DELETE',{});
  await published();
  assert.equal((await send(mount + '/', {headers:{Cookie:appCookie}})).status,404);
  assert.equal(readFileSync(join(relocated,'keep.txt'),'utf8'),'retained');
  assert.equal(readFileSync(join(installed.runtime.workspaceDir,'keep.txt'),'utf8'),'retained');
});
