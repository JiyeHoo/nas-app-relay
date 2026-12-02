import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { formatBytes } from '../packages/ui/js/storage.js';
const exec = promisify(execFile);
const source = fileURLToPath(new URL('../', import.meta.url));

function fixture(t) {
  const scratch = mkdtempSync(join(tmpdir(), 'relay deploy '));
  t.after(() => rmSync(scratch, {recursive:true, force:true}));
  const root = join(scratch, 'NAS apps');
  const executable = join(scratch,'tools');
  mkdirSync(executable);
  const config = join(scratch,'gateway.json');
  writeFileSync(config, JSON.stringify({gateway:{mode:'local'}, plugins:{
    entries:{'dsh-native-browser':{enabled:true,config:{upstreamPort:3089}}},
    load:{paths:['/previous']},allow:['previous-plugin'],
  }}), {mode:0o600});
  writeFileSync(join(executable,'openclaw'), `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2).join(' ');
if (process.env.BANNER) {
  console.log('OpenClaw CLI startup');
  process.once('exit',() => console.log('Gateway CLI finished'));
}
if (args === '--version') console.log('OpenClaw test');
else if (args === 'config file') console.log(process.env.TEST_CONFIG);
else if (args === 'config get plugins --json') console.log(process.env.TEST_EFFECTIVE_PLUGINS || '{}');
else if (args === 'config validate --json') {
  const path = process.env.OPENCLAW_CONFIG_PATH;
  if (!path || path === process.env.TEST_CONFIG || process.env.FAIL_VALIDATE) process.exit(1);
  const text = fs.readFileSync(path,'utf8');
  const valid = text.includes('// JSON5 fixture') ? text.includes('nas-app-relay') : JSON.parse(text).plugins.entries['nas-app-relay'].enabled;
  console.log(JSON.stringify({valid, path}));
} else process.exit(2);
`, {mode:0o700});
  const env = {...process.env, PATH:executable + ':' + process.env.PATH, NAS_RELAY_ROOT:root,
    NAS_RELAY_LAN_ORIGIN:'http://192.0.2.1:8080', TEST_CONFIG:config};
  delete env.NAS_RELAY_NO_OPENCLAW_EDIT;
  delete env.NAS_RELAY_MANAGE_DAEMON;
  delete env.NAS_RELAY_SRC;
  delete env.OPENCLAW_CONFIG_PATH;
  const install = (extra = {}) => exec('sh', [join(source,'scripts/install.sh')], {env:{...env, ...extra}, cwd:scratch});
  function secondSource() {
    const dir = join(scratch,'second source');
    mkdirSync(dir);
    for (const name of ['package.json','packages','scripts','templates','examples']) {
      cpSync(join(source,name),join(dir,name),{recursive:true});
    }
    writeFileSync(join(dir,'packages/plugin/release-note.txt'),'second release');
    return dir;
  }
  return {root,config,env,install,secondSource};
}

const currentPlugin = root => join(root,readlinkSync(join(root,'current')),'packages/plugin');

test('POSIX 安装、CLI、旧插件保留、重复安装与私有备份', async t => {
  const {root,config,install} = fixture(t);
  const original = readFileSync(config,'utf8');
  await install();
  const plugins = JSON.parse(readFileSync(config)).plugins;
  assert.match(readlinkSync(join(root,'current')), /^console-releases\/[a-f0-9]{64}$/);
  assert.deepEqual(plugins.load.paths, ['/previous',currentPlugin(root)]);
  assert.deepEqual(plugins.allow,['previous-plugin','nas-app-relay']);
  assert.equal(plugins.entries['dsh-native-browser'].enabled,true);
  assert.equal(plugins.entries['nas-app-relay'].config.relayRoot,root);
  assert.equal(plugins.entries['nas-app-relay'].config.manageDaemon, undefined);
  const backups = join(root,'state/backups');
  const backup = join(backups,readdirSync(backups)[0]);
  assert.equal(readFileSync(backup,'utf8'),original);
  assert.equal(statSync(backup).mode & 0o777,0o600);
  const keyFile = join(root,'state/secrets/internal-bridge.key');
  const key = readFileSync(keyFile);
  const first = readFileSync(config);
  const cli = join(root,'bin/nas-relay');
  const doctor = await exec(cli,['doctor','--json'],{cwd:'/'});
  const report = JSON.parse(doctor.stdout);
  assert.equal(realpathSync(report.root),realpathSync(root));
  assert.ok(report.disk.freeBytes >= 0 && report.disk.totalBytes >= report.disk.freeBytes);
  assert.equal(report.checks.find(item => item.id === 'disk').detail, formatBytes(report.disk.freeBytes) + ' 可用');
  assert.ok(!doctor.stdout.includes(key.toString()));
  await install();
  assert.deepEqual(readFileSync(config),first);
  assert.deepEqual(readFileSync(keyFile),key);
  assert.equal(readdirSync(backups).length,1);
});

test('校验失败时保留原配置和之前的控制台代码', async t => {
  const {root,config,install} = fixture(t);
  await install({NAS_RELAY_NO_OPENCLAW_EDIT:'1'});
  const before = readFileSync(config);
  const release = readlinkSync(join(root,'current'));
  await assert.rejects(install({FAIL_VALIDATE:'yes'}), /校验|validate/);
  assert.deepEqual(readFileSync(config),before);
  assert.equal(readlinkSync(join(root,'current')),release);
  assert.equal(readdirSync(join(root,'state/backups')).length,1);
});

test('旧 current 注册原位升级，校验失败回退软链，重装旧版本可回退插件路径', async t => {
  const {root,config,install,secondSource} = fixture(t);
  await install();
  const releaseOne = readlinkSync(join(root,'current'));
  const oldPlugin = currentPlugin(root);
  const doc = JSON.parse(readFileSync(config));
  const stable = join(root,'current/packages/plugin');
  const legacy = doc.plugins.entries['dsh-native-browser'];
  doc.plugins.load.paths = ['/previous',stable,'/third','/previous',oldPlugin,stable];
  doc.plugins.allow.push('previous-plugin');
  writeFileSync(config,JSON.stringify(doc));
  const original = readFileSync(config);
  const newer = {NAS_RELAY_SRC:secondSource()};
  await assert.rejects(install({...newer,FAIL_VALIDATE:'1'}),/validate/);
  assert.deepEqual(readFileSync(config),original);
  assert.equal(readlinkSync(join(root,'current')),releaseOne);
  await install(newer);
  const newPlugin = currentPlugin(root);
  assert.notEqual(newPlugin,oldPlugin);
  const after = JSON.parse(readFileSync(config)).plugins;
  assert.deepEqual(after.load.paths,['/previous',newPlugin,'/third','/previous']);
  assert.deepEqual(after.entries['dsh-native-browser'],legacy);
  assert.deepEqual(after.allow,doc.plugins.allow);
  const live = readFileSync(config);
  await install(newer);
  assert.deepEqual(readFileSync(config),live);
  await install();
  assert.equal(currentPlugin(root),oldPlugin);
  assert.deepEqual(JSON.parse(readFileSync(config)).plugins.load.paths,['/previous',oldPlugin,'/third','/previous']);
});

test('安装保留外部来源及软链伪装的发行目录', async t => {
  const {root,config,install,secondSource} = fixture(t);
  await install();
  const original = JSON.parse(readFileSync(config));
  const previous = readlinkSync(join(root,'current'));
  const newer = {NAS_RELAY_SRC:secondSource()};
  async function rejected(doc,pattern) {
    writeFileSync(config, JSON.stringify(doc));
    const before = readFileSync(config);
    await assert.rejects(install(newer),pattern);
    assert.deepEqual(readFileSync(config),before);
    assert.equal(readlinkSync(join(root,'current')),previous);
  }
  let doc = structuredClone(original);
  doc.plugins.entries['nas-app-relay'].config.relayRoot = '/another/root';
  await rejected(doc,/外部插件登记/);
  doc = structuredClone(original);
  doc.plugins.load.paths = ['/previous','/vendor/custom-relay'];
  await rejected(doc,/自定义加载位置/);
  doc = structuredClone(original);
  doc.plugins.installs = {'nas-app-relay':{source:'path',sourcePath:'/vendor/custom-relay'}};
  await rejected(doc,/外部插件登记/);
  const alias = join(root,'console-releases','0'.repeat(64));
  symlinkSync(join(root,previous),alias);
  doc = structuredClone(original);
  doc.plugins.load.paths = [join(alias,'packages/plugin')];
  await rejected(doc,/软链接/);
});

test('继承的插件路径由其源文件管理，升级中止时保留原有配置', async t => {
  const {root,config,install,secondSource} = fixture(t);
  await install();
  const previous = readlinkSync(join(root,'current'));
  const plugins = JSON.parse(readFileSync(config)).plugins;
  const included = join(root,'plugin-defaults.json');
  const includedText = JSON.stringify(plugins);
  writeFileSync(included,includedText);
  const raw = JSON.stringify({plugins:{$include:included}});
  writeFileSync(config,raw);
  await assert.rejects(install({NAS_RELAY_SRC:secondSource(),TEST_EFFECTIVE_PLUGINS:includedText}),/声明旧路径的 \$include/);
  assert.equal(readFileSync(config,'utf8'),raw);
  assert.equal(readFileSync(included,'utf8'),includedText);
  assert.equal(readlinkSync(join(root,'current')),previous);
});

test('JSON5 路径更新保留其他条目、注释与尾逗号', async () => {
  const { pinPluginLoadPaths } = await import('../packages/core/config-edit.mjs');
  const raw = "{plugins:{load:{paths:['/other', /* marker */ '/old', '/x', '/ol\\u0064',]},},}";
  const result = pinPluginLoadPaths(raw,['/old','/old'],'/new');
  assert.equal(result,"{plugins:{load:{paths:['/other', /* marker */ \"/new\", '/x', ]},},}");
});

test('按属性修改 JSON5，原有注释、相对 include、继承数组及私有设置保持原样', async () => {
  const { patchDocument } = await import('../packages/core/config-edit.mjs');
  const original = `{ // existing
    gateway: {$include:'gateway.json5'},
    plugins: { $include: './plugin-defaults.json5',
      load: { paths: [ './other' /* file */, ] },
      entries: {'dsh-native-browser': {enabled:true,config:{display:"}, // literal"}}}
    }
  }`;
  const result = patchDocument(original,{plugins:{
    load:{paths:['./relay']},entries:{'dsh-native-browser':{enabled:false},'nas-app-relay':{enabled:true}},
    allow:['nas-app-relay'],
  }});
  assert.ok(result.includes("gateway: {$include:'gateway.json5'}"));
  assert.ok(result.includes("$include: './plugin-defaults.json5'"));
  assert.ok(result.includes("'./other' /* file */,"));
  assert.ok(result.includes('enabled:false,config:{display:"}, // literal"}'));
  assert.ok(result.includes('"./relay"'));
  assert.ok(result.includes('"allow": ["nas-app-relay"]'));
});

test('Gateway 托管支持显式开启、重复安装保留与切回独立服务', async t => {
  const {config,install} = fixture(t);
  const read = () => JSON.parse(readFileSync(config)).plugins.entries['nas-app-relay'].config.manageDaemon;
  assert.match((await install({NAS_RELAY_MANAGE_DAEMON:'1'})).stdout,/Gateway 重新加载插件后将启动/);
  assert.equal(read(),true);
  const enabled = readFileSync(config);
  await install();
  assert.deepEqual(readFileSync(config),enabled);
  assert.match((await install({NAS_RELAY_MANAGE_DAEMON:'0'})).stdout,/用现有服务管理器启动/);
  assert.equal(read(),false);
  const disabled = readFileSync(config);
  await assert.rejects(install({NAS_RELAY_MANAGE_DAEMON:'yes'}),/NAS_RELAY_MANAGE_DAEMON/);
  assert.deepEqual(readFileSync(config),disabled);
});

test('OpenClaw 在 config file/get/validate 输出前后附加横幅时仍定位正确的配置', async t => {
  const {config,install,root} = fixture(t);
  writeFileSync(config, '{ // JSON5 fixture\n gateway: {mode:"local"}, plugins: {}\n}');
  await install({BANNER:'1'});
  assert.ok(readFileSync(config,'utf8').includes('nas-app-relay'));
  assert.equal(JSON.parse(readFileSync(join(root,'state/config.json'))).openclaw.configPath,config);
});
