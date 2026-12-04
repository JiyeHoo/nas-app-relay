#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { validId } from '../core/paths.mjs';
import { createStore } from '../core/state-store.mjs';
import { doctor } from '../core/doctor.mjs';
import { redactSecret } from '../core/redact.mjs';

const help = `用法
  nas-relay doctor [--json]
  nas-relay serve
  nas-relay self-update status|check
  nas-relay self-update apply --version <版本> --yes
  nas-relay self-update apply --source-path <绝对路径> --sha256 <SHA-256> --yes
  nas-relay self-update rollback --yes
  nas-relay list [--json]
  nas-relay templates list|refresh
  nas-relay install <模板 ID> [--app-id <应用 ID>] [--version <版本>] [--lan|--no-lan] [--mobile|--no-mobile] [--strategy npm|python-wheel|single-binary|auto]
  nas-relay adopt dsh --detect|--readonly|--takeover
  nas-relay start|stop|restart <应用 ID>
  nas-relay upgrade <应用 ID> --version <版本>
  nas-relay rollback <应用 ID> [--version <版本>]
  nas-relay uninstall <应用 ID> [--purge-data --yes]
  nas-relay tasks list|show|retry|cancel [任务 ID]
  nas-relay route list
  nas-relay route check <应用 ID>
  nas-relay route enable|disable <应用 ID> --channel lan|mobile [--restart]`;

function output(value) {
  console.log(JSON.stringify(value, null, 2));
}

async function request(store, path, method = 'GET', body) {
  const config = store.config();
  const headers = { 'X-Relay-Bridge-Secret': store.key('internal-bridge'), Origin: config.channels.lan.origin };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let reply;
  try {
    reply = await fetch(`http://127.0.0.1:${config.daemon.port}/api/v1/${path}`, {
      method, headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(120_000),
    });
  } catch (err) {
    if (err.cause?.code === 'ECONNREFUSED') throw new Error('无法连接 nas-relayd，请先运行 nas-relay serve');
    throw err;
  }
  const data = await reply.json();
  if (!reply.ok) throw new Error(`${data.code || reply.status} · ${data.message || '请求失败'}`);
  return data;
}

async function followTask(store, id, json) {
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(id)) throw new Error('服务返回无效任务 ID');
  const states = new Map();
  if (!json) console.log('任务', id);
  for (;;) {
    const task = await request(store, 'tasks/' + id);
    for (const stage of task.stages ?? []) {
      if (!json && stage.status !== 'pending' && states.get(stage.id) !== stage.status) {
        console.log(stage.label, stage.status, redactSecret(stage.detail ?? ''));
        states.set(stage.id,stage.status);
      }
    }
    if (['succeeded','failed','cancelled'].includes(task.status)) {
      if (json) output(task);
      else console.log(redactSecret(task.message || task.status));
      if (task.status !== 'succeeded') process.exitCode = 1;
      return;
    }
    await delay(400);
  }
}

async function main(args) {
  if (!args.length || args.includes('--help') || args[0] === 'help') return console.log(help);
  const {positionals, values} = parseArgs({args, allowPositionals:true, options: {
    json:{type:'boolean'}, channel:{type:'string'}, restart:{type:'boolean'}, strategy:{type:'string'},version:{type:'string'},
    'app-id':{type:'string'},lan:{type:'boolean'},mobile:{type:'boolean'},'no-lan':{type:'boolean'},'no-mobile':{type:'boolean'},
    'source-path':{type:'string'},sha256:{type:'string'},
    detect:{type:'boolean'},readonly:{type:'boolean'},takeover:{type:'boolean'},'purge-data':{type:'boolean'},yes:{type:'boolean'},
  }});
  const [command, action, id] = positionals;
  const store = createStore(process.env.NAS_RELAY_ROOT || '/srv/nas-apps', {lanOrigin: process.env.NAS_RELAY_LAN_ORIGIN});
  if (command === 'doctor' && positionals.length === 1) {
    const report = await doctor(store);
    if (values.json) output(report);
    else console.table(report.checks.map(({label,status,detail}) => ({检查:label,结果:status,说明:detail})));
    if (!report.ok) process.exitCode = 1;
    return;
  }
  if (command === 'serve' && positionals.length === 1) {
    await import('../daemon/main.mjs');
    return;
  }
  if (command === 'self-update' && positionals.length === 2) {
    const path='system/self-update';
    if (action==='status') return output(await request(store,path+'/status'));
    if (action==='check') return output(await request(store,path+'/check','POST',{}));
    if (!values.yes) throw new Error('请加 --yes 确认更新期间控制台与托管应用会暂时断开');
    if (action==='apply') return output(await request(store,path+'/apply','POST',{
      confirmRestart:true,...(values['source-path'] ? {sourcePath:values['source-path'],sha256:values.sha256} : {version:values.version}),
    }));
    if (action==='rollback') {
      const current=await request(store,path+'/status');
      if (!current.previous) throw new Error('没有可回滚版本');
      return output(await request(store,path+'/rollback','POST',{targetRelease:current.previous.releaseHash,confirmRestart:true}));
    }
    throw new Error('未知的应用中心更新操作');
  }
  if (command === 'list' && positionals.length === 1) {
    const apps = (await request(store, 'apps')).apps;
    if (values.json) return output(apps);
    if (!apps.length) return console.log('尚未登记应用');
    return console.table(apps.map(({id, name, managementMode, currentVersion, desiredState}) =>
      ({id, name, managementMode, currentVersion, desiredState})));
  }
  if (command === 'templates' && action === 'list' && positionals.length === 2) return output(await request(store, 'templates'));
  if (command === 'templates' && action === 'refresh' && positionals.length === 2)
    return output(await request(store, 'templates/refresh', 'POST', {}));
  if (command === 'tasks') {
    if (action === 'list' && !id) return output(await request(store,'tasks'));
    if (!id || !/^[A-Za-z0-9_-]{1,96}$/.test(id) || positionals.length !== 3) throw new Error('请指定任务 ID');
    if (action === 'show') return output(await request(store, 'tasks/' + id));
    if (['retry','cancel'].includes(action)) {
      const result = await request(store, 'tasks/' + id + '/' + action, 'POST', {});
      if (action === 'retry') return followTask(store,result.taskId ?? id,values.json);
      return output(result);
    }
  }
  if (command === 'adopt' && action === 'dsh' && positionals.length === 2) {
    if ([values.detect,values.readonly,values.takeover].filter(Boolean).length !== 1)
      throw new Error('请选择 --detect、--readonly 或 --takeover');
    if (values.detect) return output(await request(store,'apps/detect','POST',{}));
    if (values.readonly) return output(await request(store,'apps/adopt','POST',{id:action,mode:'readonly'}));
    return output(await request(store,'apps/dsh/takeover','POST',{}));
  }
  if (['install','start','stop','restart','upgrade','rollback','uninstall'].includes(command)) {
    if (positionals.length !== 2 || !validId(action)) throw new Error('请指定有效的应用或模板 ID');
    let result;
    if (command === 'install') {
      if ((values.lan && values['no-lan']) || (values.mobile && values['no-mobile'])) throw new Error('渠道开关互相矛盾');
      const body = {version:values.version,enabledChannels:{lan:!values['no-lan'],mobile:!!values.mobile}};
      if (values['app-id']) {
        if (!validId(values['app-id'])) throw new Error('应用 ID 无效');
        body.appId = values['app-id'];
      }
      if (values.strategy) {
        if (!['npm','python-wheel','single-binary','auto'].includes(values.strategy)) throw new Error('请选择有效的安装方式');
        body.strategy = values.strategy;
      }
      result = await request(store, 'templates/' + action + '/install','POST',body);
    } else if (command === 'uninstall') {
      const body = {purgeData: !!values['purge-data']};
      if (body.purgeData) {
        if (!values.yes) throw new Error('清空应用数据需要同时指定 --purge-data --yes');
        const app = (await request(store,'apps')).apps.find(item => item.id === action);
        if (!app || app.managementMode !== 'managed') throw new Error('仅支持清理控制台托管的应用数据');
        body.confirmAppName = app.name;
      }
      result = await request(store, 'apps/' + action,'DELETE',body);
    } else {
      if (command === 'upgrade' && !values.version) throw new Error('升级需要 --version <版本>');
      result = await request(store, 'apps/' + action + '/' + command,'POST',{version: values.version});
    }
    if (result.taskId) return followTask(store,result.taskId,values.json);
    return output(result);
  }
  if (command === 'route') {
    if ((!action || action === 'list') && !id) return output(await request(store, 'routes'));
    if (positionals.length !== 3 || !/^[a-z][a-z0-9-]*$/.test(id)) throw new Error('需要有效的应用 ID');
    if (action === 'check') return output(await request(store, `routes/${id}/check`, 'POST', {}));
    if (['enable','disable'].includes(action) && ['lan','mobile'].includes(values.channel)) {
      return output(await request(store, `routes/${id}`, 'PATCH', {
        enabledChannels: {[values.channel]: action === 'enable'}, confirmRestart: values.restart === true,
      }));
    }
  }
  throw new Error(help);
}

main(process.argv.slice(2)).catch(err => {
  console.error(redactSecret(err.message));
  process.exitCode = 1;
});
