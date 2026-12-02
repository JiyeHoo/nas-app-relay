import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../packages/core/state-store.mjs';
import { adoptReadonly, detectExistingApps, recoverLegacyTakeover, takeoverLegacyDsh } from '../packages/core/adopter.mjs';
import { updateOpenClawPlugin } from '../packages/core/openclaw-config.mjs';
import { writeJson } from '../packages/core/atomic-fs.mjs';

async function setup(t) {
  const root = mkdtempSync(join(tmpdir(),'relay-adopt-'));
  t.after(() => rmSync(root,{force:true,recursive:true}));
  const configPath = join(root,'openclaw.json');
  const store = createStore(root,{lanOrigin:'http://192.0.2.10:8080',configPath});
  const app = createServer((_req,res) => { res.writeHead(401); res.end(); });
  await new Promise(resolve => app.listen(0,'127.0.0.1',resolve));
  t.after(() => {app.closeAllConnections();app.close();});
  const token = join(root,'launch.token');
  writeFileSync(token,randomBytes(32).toString('base64url'), {mode:0o600});
  const config = { plugins:{allow:['dsh-native-browser'],entries:{
    'dsh-native-browser':{enabled:true, config:{upstreamPort:app.address().port,launchTokenFile:token,
      browserOrigins:Object.values(store.config().channels)}},
  }}};
  writeFileSync(configPath,JSON.stringify(config), {mode:0o600});
  const path = process.env.PATH;
  t.after(() => {process.env.PATH = path;});
  process.env.PATH = root + ':' + path;
  writeFileSync(join(root,'openclaw'),`#!/usr/bin/env node
const fs = require('node:fs');
const path = process.env.OPENCLAW_CONFIG_PATH;
if (!path || !path.includes('.nas-relay-') || fs.existsSync(path.split('/').slice(0,-1).join('/')+'/reject')) process.exit(1);
const p = JSON.parse(fs.readFileSync(path)).plugins.entries;
console.log(JSON.stringify({valid:!!p['nas-app-relay'].enabled && !p['dsh-native-browser'].enabled,path}));
`, {mode:0o700});
  return {root,store,configPath,token};
}

test('只读登记验证目标服务与私有凭据，保留旧插件配置和快照版本', async t => {
  const {store,configPath,token} = await setup(t);
  const before = readFileSync(configPath), routes = store.routes();
  chmodSync(token,0o644);
  assert.equal((await detectExistingApps(store)).candidates.length,0);
  chmodSync(token,0o600);
  assert.equal((await detectExistingApps(store)).diagnostics.httpStatus,401);
  const record = await adoptReadonly(store);
  assert.equal(record.managementMode,'external-readonly');
  await adoptReadonly(store);
  assert.deepEqual(readFileSync(configPath),before);
  assert.deepEqual(store.routes(),routes);
  assert.equal(store.apps().length,1);
});

test('接管需校验成功，允许旧路径和新路径并保留原进程', async t => {
  const {root,store,configPath} = await setup(t);
  await adoptReadonly(store);
  const before = readFileSync(configPath);
  writeFileSync(join(root,'reject'),'');
  await assert.rejects(takeoverLegacyDsh(store),/validate/);
  assert.deepEqual(readFileSync(configPath),before);
  assert.equal(store.apps()[0].managementMode,'external-readonly');
  rmSync(join(root,'reject'));
  const result = await takeoverLegacyDsh(store);
  assert.deepEqual(readFileSync(result.backupPath),before);
  assert.equal(statSync(result.backupPath).mode & 0o777,0o600);
  assert.equal(result.app.managementMode,'relay-only');
  assert.equal(store.routes().apps[0].legacyAlias,'/openclaw/dsh');
  const res = await fetch('http://127.0.0.1:' + result.app.runtime.port);
  assert.equal(res.status,401);
  await res.body.cancel();
});

test('接管中断只恢复本次修改，避免覆盖管理员并发配置', async t => {
  const {root,store,configPath} = await setup(t);
  await adoptReadonly(store);
  const before = readFileSync(configPath);
  const receipt = join(root,'state/legacy-takeover.json');
  updateOpenClawPlugin({root, configPath, takeover:true,
    onValidated:checked => writeJson(receipt,{...checked,id:'dsh'})});
  const after = readFileSync(configPath);
  assert.notDeepEqual(after,before);
  writeFileSync(configPath,'{}');
  assert.throws(() => recoverLegacyTakeover(store), /新的修改/);
  assert.equal(readFileSync(configPath,'utf8'),'{}');
  writeFileSync(configPath,after);
  recoverLegacyTakeover(store);
  assert.deepEqual(readFileSync(configPath),before);
  assert.equal(existsSync(receipt),false);
});

test('首批 DSH 在本机 401 与独立旧渠道配置相符时可只读登记，禁止无凭据接管', async t => {
  const {root,store,configPath} = await setup(t);
  const config = JSON.parse(readFileSync(configPath));
  const old = config.plugins.entries['dsh-native-browser'];
  const port = old.config.upstreamPort;
  old.config = {upstreamPort:port,browserOrigin:store.config().channels.lan.origin,allowPortlessLanHost:true,allowAndroidRelay:true};
  config.plugins.load = {paths:['/home/node/.openclaw/dsh-native-browser-relay-plugin']};
  writeFileSync(configPath,JSON.stringify(config));
  const original = readFileSync(configPath), snapshot = store.routes();
  const detected = await detectExistingApps(store);
  assert.equal(detected.candidates.length,1);
  assert.equal(detected.diagnostics.httpStatus,401);
  const record = await adoptReadonly(store);
  assert.equal(record.external.takeoverAvailable,false);
  assert.equal(record.runtime.launchTokenFile,undefined);
  const { drawerContent } = await import('../packages/ui/js/drawers.js');
  const { newWizard } = await import('../packages/ui/js/access-wizard.js');
  const ui = {drawer:{type:'adopt',form:newWizard([record])},detection:detected,config:store.config(),templates:[],apps:[record]};
  assert.doesNotMatch(drawerContent(ui),/data-action="takeover"/);
  ui.drawer = {type:'lifecycle',id:'dsh'};
  assert.doesNotMatch(drawerContent(ui),/data-action="takeover"/);
  assert.deepEqual(record.routing.enabledChannels,{lan:true,mobile:true});
  assert.deepEqual(record.external.origins,Object.values(store.config().channels));
  await assert.rejects(takeoverLegacyDsh(store),{code:'TAKEOVER_CREDENTIAL_UNAVAILABLE'});
  assert.deepEqual(readFileSync(configPath),original);
  assert.deepEqual(store.routes(),snapshot);
  assert.deepEqual(store.apps(),[record]);
  old.config.allowAndroidRelay = false;
  writeFileSync(configPath,JSON.stringify(config));
  assert.equal((await detectExistingApps(store)).candidates[0].routing.enabledChannels.mobile,false);
  old.enabled = false;
  writeFileSync(configPath,JSON.stringify(config));
  assert.equal((await detectExistingApps(store)).candidates.length,0);
  old.enabled = true;
  old.config.browserOrigin = 'http://192.0.2.10:8080/path';
  writeFileSync(configPath,JSON.stringify(config));
  assert.equal((await detectExistingApps(store)).candidates.length,0);
});
