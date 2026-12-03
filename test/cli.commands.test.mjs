import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createStore } from '../packages/core/state-store.mjs';
const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../packages/cli/bin.mjs',import.meta.url));

test('CLI 使用认证桥接控制面、等待终态并保留重试 ID', async t => {
  const root = mkdtempSync(join(tmpdir(),'relay-cli-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  let state, failed = true, observed = [];
  const server = createServer(async (req,res) => {
    if (req.headers['x-relay-bridge-secret'] !== state.key('internal-bridge') ||
        req.headers.origin !== state.config().channels.lan.origin) {
      res.writeHead(401); res.end('{}'); return;
    }
    let data = '';
    for await (const chunk of req) data += chunk;
    observed.push({url:req.url,method:req.method,body:data ? JSON.parse(data) : null});
    res.setHeader('Content-Type','application/json');
    if (['/api/v1/templates/dsh/install','/api/v1/templates/filebrowser/install','/api/v1/tasks/t1/retry'].includes(req.url)) {
      res.writeHead(202); res.end('{"taskId":"t1"}');
    } else if (req.url === '/api/v1/tasks/t1') {
      res.end(JSON.stringify({id:'t1',status:failed ? 'failed' : 'succeeded', stages:[],message:'task ended'}));
    } else res.end('{"ok":true}');
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => {server.closeAllConnections();server.close();});
  state = createStore(root,{port:server.address().port,lanOrigin:'http://192.0.2.3:8080'});
  const command = (...args) => exec(process.execPath,[cli,...args],{env:{...process.env,NAS_RELAY_ROOT:root}});
  await assert.rejects(command('install','dsh','--strategy','python-wheel','--mobile','--json'),
    err => err.code === 1 && JSON.parse(err.stdout).status === 'failed');
  assert.equal(observed[0].url,'/api/v1/templates/dsh/install');
  assert.deepEqual(observed[0].body,{enabledChannels:{lan:true,mobile:true},strategy:'python-wheel'});
  failed = false;
  await command('templates','refresh');
  assert.deepEqual(observed.at(-1),{url:'/api/v1/templates/refresh',method:'POST',body:{}});
  await command('install','filebrowser','--app-id','files','--strategy','single-binary');
  const generic = observed.find(item=>item.url==='/api/v1/templates/filebrowser/install');
  assert.deepEqual(generic?.body,{appId:'files',enabledChannels:{lan:true,mobile:false},strategy:'single-binary'});
  assert.equal(JSON.parse((await command('tasks','retry','t1','--json')).stdout).id,'t1');
  await command('route','disable','dsh','--channel','mobile','--restart');
  assert.deepEqual(observed.at(-1).body,{enabledChannels:{mobile:false},confirmRestart:true});
  const count = observed.length;
  await assert.rejects(command('uninstall','dsh','--purge-data'),/--yes/);
  assert.equal(observed.length,count);
});
