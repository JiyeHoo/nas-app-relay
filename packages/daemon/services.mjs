import { createConsoleUpdate } from './console-update.mjs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkAppRoute } from '../core/route-checker.mjs';
import { supportsStrategy } from '../core/template-loader.mjs';
import { findStoreUpdate, validStoreVersion } from '../core/app-update.mjs';
import { getCatalog, refreshCatalog } from '../core/store-registry.mjs';
import { readStoreMedia } from '../core/store-media.mjs';
import { createSupervisor, desiredTrustedHosts } from '../core/runtime/process-supervisor.mjs';
import { createInstaller } from '../core/installer.mjs';
import { TaskRunner, streamTask } from '../core/task-runner.mjs';
import { detectExistingApps, adoptReadonly, takeoverLegacyDsh, recoverLegacyTakeover, probeExternalService } from '../core/adopter.mjs';
import { findApp, httpError } from './api-v1.mjs';
import { validId } from '../core/paths.mjs';
import { createTelemetry } from '../core/telemetry.mjs';
import { customWebApp, probeCustomWebApp, registerCustomWebApp, serviceHomePath, webStatusReady } from '../core/custom-web-app.mjs';
import {switchWorkspace} from '../core/workspace-copy.mjs';
import {dataSelection} from '../core/storage.mjs';

const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const ok = body => ({body});
const accepted = body => ({status:202,body});
const needsRestart = () => httpError(409,'RESTART_REQUIRED','更新 DSH 信任主机需重启应用，已保存的会话和文件会保留');
function managed(app) {
  if (app.managementMode !== 'managed') throw httpError(409,'EXTERNAL_PROCESS','外部应用的进程由原服务管理');
}

function mobileHash(app,config) {
  return createHash('sha256').update(JSON.stringify([app.currentVersion,app.routing,config.channels.mobile])).digest('hex');
}

export async function verifyPublished(store,app) {
  // The request-driven gateway caches stat() for up to 250 ms.
  let report;
  for (let attempt=0; attempt<4; ++attempt) {
    report = await checkAppRoute(store, app);
    if (report.steps.every(step => step.status !== 'fail')) {
      store.update(({apps})=>{
        const current=apps.find(item=>item.id===app.id);
        if (current) (current.verification ??= {}).lastRouteCheck=report;
      });
      return report;
    }
    // An old snapshot can simultaneously return an old revision and a 404
    // for the brand-new route. Wait for the gateway before judging its routes.
    if (report.steps.find(step=>step.id==='plugin')?.status !== 'fail') break;
    await sleep(300);
  }
  throw new Error(report.steps.filter(s=>s.status==='fail').map(s=>s.label + ' · ' + s.detail).join('，'));
}

function installOptions(body,template) {
  const {strategy, enabledChannels={lan:true,mobile:false},workspaceDir,dataRoot} = body;
  if (!template.compatible) throw httpError(400,'UNSUPPORTED_TEMPLATE',template.compatibilityReason);
  if (strategy !== undefined && !['npm','python-wheel','single-binary','auto'].includes(strategy))
    throw httpError(400,'INVALID_STRATEGY','安装方式无效');
  const supports = release => release?.strategies.some(item =>
    supportsStrategy(item) && (!strategy || strategy === 'auto' || strategy === item.type));
  const defaultRelease = template.versions.find(v=>v.version===template.defaultVersion);
  const version = body.version === undefined
    ? (supports(defaultRelease) ? template.defaultVersion : template.versions.find(supports)?.version ?? template.defaultVersion)
    : body.version;
  const release = template.versions.find(v=>v.version===version);
  if (!release) throw httpError(400,'INVALID_VERSION','请选择模板已审核的版本');
  if (!supports(release))
    throw httpError(400,'INVALID_STRATEGY','这个版本没有适合当前设备的安装方式');
  if (!enabledChannels || !['lan','mobile'].every(key=>typeof enabledChannels[key]==='boolean'))
    throw httpError(400,'INVALID_CHANNEL','请确认开放的渠道');
  if (workspaceDir !== undefined && (typeof workspaceDir !== 'string' || !workspaceDir.startsWith('/') || workspaceDir.length>4096))
    throw httpError(400,'INVALID_WORKSPACE','请选择已授权的工作目录绝对路径');
  if (dataRoot !== undefined && (workspaceDir !== undefined || typeof dataRoot!=='string' || !dataRoot.startsWith('/') || dataRoot.length>4096))
    throw httpError(400,'INVALID_STORAGE_PATH','请选择一个应用数据目录');
  return {templateId:template.id, version, ...(strategy && strategy!=='auto' && {strategy}), enabledChannels:{lan:enabledChannels.lan,mobile:enabledChannels.mobile}, ...(workspaceDir && {workspaceDir}), ...(dataRoot && {dataRoot})};
}

export function createServices(store, overrides={}) {
  const catalogOptions = {listBuiltin:overrides.listTemplates,fetchImpl:overrides.fetchCatalog};
  const readCatalog = () => getCatalog(store,catalogOptions);
  const catalog = () => readCatalog().templates;
  const catalogResponse = ({templates,added,updated,...metadata}) => ({
    templates, store:metadata, ...(added !== undefined && {added,updated}),
  });
  function validateStoreUpgrade(app,{fromVersion,version}) {
    if (!validStoreVersion(fromVersion) || !validStoreVersion(version))
      throw httpError(400,'INVALID_VERSION','请选择有效的应用版本');
    if (app?.currentVersion !== fromVersion)
      throw httpError(409,'APP_VERSION_CHANGED','应用的当前版本已变更，请重新查看应用的更新信息');
    const template = catalog().find(item=>item.id===app.templateId);
    if (findStoreUpdate(app,template)?.version !== version)
      throw httpError(409,'STORE_UPDATE_CHANGED','商店可用版本已变更，请重新查看应用的更新信息');
  }
  const supervisor = overrides.supervisor || createSupervisor(store);
  const telemetry = createTelemetry(() => store.apps().filter(app=>app.managementMode==='managed').flatMap(app=>{
    const owner=supervisor.ownedProcess?.(app.id);
    return owner ? [{id:app.id,...owner}] : [];
  }));
  const installer = overrides.installer || createInstaller(store,supervisor,{
    checkRoute:app=>verifyPublished(store,app),listTemplates:catalog,fetchArtifact:overrides.fetchArtifact,
  });
  function atMigrationTarget(app,{dataRoot,volumeId}) {
    if (app?.managementMode !== 'managed') return false;
    const {workspaceStorage,workspaceDir}=app.runtime;
    if (volumeId==='system') return !workspaceStorage && dataRoot===store.paths.apps && workspaceDir===join(store.paths.apps,app.id,'workspace');
    return workspaceStorage?.volumeId===volumeId && workspaceStorage?.dataRoot===dataRoot;
  }
  function migrate(id,options,stage,context) {
    const current=findApp(store,id);
    managed(current);
    if (current.createdAt!==options.instanceCreatedAt)
      throw httpError(409,'INSTANCE_CHANGED','原任务对应的应用实例已变更，请重新发起操作');
    if (current.runtime.workspaceDir!==options.sourceWorkspaceDir && !atMigrationTarget(current,options))
      throw httpError(409,'WORKSPACE_CHANGED','应用已切换到其他工作区，请重新选择目标目录');
    const template=current.storageTemplate ?? catalog().find(t=>t.id===current.templateId);
    if (!template) throw httpError(409,'UNKNOWN_TEMPLATE','找不到这个应用的模板');
    return switchWorkspace(store,supervisor,template,current,options.dataRoot,options.confirmRestart,stage,options.volumeId,context);
  }
  const runner = new TaskRunner(store,(operation,id,options,stage,context)=>operation==='migrate' ?
    migrate(id,options,stage,context) : installer.execute(operation,id,options,stage,context),{
    canResumeUninstall:(...args)=>installer.canResumeUninstall?.(...args),atMigrationTarget,validateStoreUpgrade,
  });
  const pendingProbes = new Map();
  function runtimeState(app) {
    if (app.managementMode === 'managed') return supervisor.status(app.id);
    const { bindHost = '127.0.0.1', port } = app.runtime;
    const path = serviceHomePath(app);
    const key = JSON.stringify([bindHost,port,path,app.templateId]);
    // Concurrent list requests share only a probe that is still running.
    // After it finishes, the next refresh always observes the current listener.
    if (!pendingProbes.has(key)) {
      const probe = probeExternalService(bindHost,port,1500,path).then(httpStatus => {
        if (httpStatus === null) return {state:'stopped', httpStatus};
        // Read-only DSH registration required its unauthenticated 401. A new
        // service on the same port can instead return an unrelated 200 page.
        let ready = httpStatus < 500;
        if (app.templateId === 'dsh') ready = httpStatus === 401;
        if (app.templateId === 'custom') ready = webStatusReady(httpStatus);
        return {state:ready ? 'running' : 'unhealthy', httpStatus};
      }).finally(() => pendingProbes.delete(key));
      pendingProbes.set(key, probe);
    }
    return pendingProbes.get(key);
  }
  async function restartRunning(id) {
    await supervisor.stop(id);
    return supervisor.start(findApp(store,id));
  }
  // Roll back only the fields owned by this edit. Other applications may have
  // completed independent tasks while the affected processes were restarting.
  let configuring = false;
  async function changeChannels(newConfig, appId, patch, confirm, storeSettings) {
    const settings = !appId;
    const original = store.config();
    const candidates = settings ? store.apps() : [findApp(store,appId)];
    if (settings && candidates.some(app=>app.templateId==='custom' &&
        Object.values(newConfig).some(channel=>Number(new URL(channel.origin).port) === app.runtime.port)))
      throw httpError(409,'RESERVED_PORT','这个入口端口已关联到自建应用，请选择平台入口地址');
    const ids = candidates.map(a=>a.id);
    if (configuring || (settings && runner.pending.size)) throw httpError(409,'APP_BUSY','请待当前操作完成后更新入口');
    if (settings) configuring = true;
    try { await runner.exclusive(['relay-system-config',...ids], async () => {
      const apps = ids.map(id => findApp(store,id));
      const oldChannels = original.channels;
      const previous = new Map(apps.map(app=>[app.id,{
        enabled:app.routing.enabledChannels, verification:app.verification, hosts:app.runtime.activeTrustedHosts,
      }]));
      const newTrusted = new Map(), restart = [];
      for (const app of apps) {
        const next = structuredClone(app);
        if (patch) Object.assign(next.routing.enabledChannels,patch);
        const hosts = desiredTrustedHosts(next,{...original,channels:newConfig});
        if (app.managementMode==='managed') {
          newTrusted.set(app.id, hosts);
          if (app.desiredState === 'running' && !same(hosts,desiredTrustedHosts(app,original))) restart.push(app.id);
        }
      }
      if (restart.length && !confirm) throw needsRestart();
      store.update(({config,apps:registry})=>{
        if (settings) config.channels = newConfig;
        for (const app of registry.filter(a=>previous.has(a.id))) {
          if (patch) Object.assign(app.routing.enabledChannels,patch);
          (app.verification ??= {}).lastRouteCheck=null;
          const before=previous.get(app.id).enabled.mobile;
          if (before !== app.routing.enabledChannels.mobile || !same(oldChannels.mobile,newConfig.mobile)) {
            app.verification = {...app.verification,mobileVerifiedAt:null,mobileVerifiedConfigHash:null};
          }
        }
      });
      try {
        for (const id of restart) await restartRunning(id);
        if (restart.length) store.update(({apps})=>{
          for (const app of apps.filter(a=>restart.includes(a.id))) app.runtime.activeTrustedHosts = newTrusted.get(app.id);
        });
        for (const id of restart) {
          const report=await checkAppRoute(store,findApp(store,id));
          store.update(({apps})=>{ apps.find(a=>a.id===id).verification.lastRouteCheck=report; });
        }
        if (storeSettings) store.update(({config})=>{ config.store = storeSettings; });
      } catch (error) {
        store.update(({config,apps})=>{
          if (settings) config.channels = oldChannels;
          for (const app of apps.filter(a=>previous.has(a.id))) {
            const old=previous.get(app.id);
            if (patch) app.routing.enabledChannels=old.enabled;
            app.verification=old.verification;
            app.runtime.activeTrustedHosts=old.hosts;
          }
        });
        const restore = await Promise.allSettled(restart.map(restartRunning));
        const failed=restore.some(x=>x.status==='rejected');
        throw httpError(503,'RESTART_FAILED',failed?'已还原入口设置，应用恢复失败，请检查运行日志':'启动失败，已恢复原设置和服务');
      }
    }); } finally { if (settings) configuring = false; }
  }

  const consoleUpdate = createConsoleUpdate(store,runner,{fetchImpl:overrides.fetchCatalog});

  async function handle({req,res,pathname,body}) {
    const {method}=req;
    if (configuring && method!=='GET') throw httpError(409,'CONFIG_BUSY','正在更新入口，请稍后再试');
    const [,resource,id,action,extra]=pathname.split('/');
    if (extra !== undefined) throw httpError(404,'NOT_FOUND','找不到该接口');
    if (resource==='templates') {
      if (method==='GET' && !id) return ok(catalogResponse(readCatalog()));
      if (method==='POST' && id==='refresh' && !action)
        return ok(catalogResponse(await refreshCatalog(store,catalogOptions)));
      const template = method==='POST' && action==='install' && catalog().find(t=>t.id===id);
      if (method==='POST' && action==='install' && template) {
        const appId = body.appId ?? id;
        if (!validId(appId) || appId === 'relay-system-config') throw httpError(400,'INVALID_APP_ID','应用 ID 须以小写字母开头，仅含字母、数字及短横线');
        if (store.apps().some(a=>a.id===appId)) throw httpError(409,'APP_EXISTS','此应用已登记或已安装');
        const options=installOptions(body,template);
        if (!options.workspaceDir) {
          const selected=dataSelection(store,options.dataRoot);
          Object.assign(options,{dataRoot:selected.path,volumeId:selected.volume.id});
        }
        return accepted(runner.run('install',appId,options));
      }
    }
    if (resource==='tasks') {
      if (!id && method==='GET') return ok({tasks:runner.list()});
      if (id && method==='GET' && !action) return ok(runner.get(id));
      if (action==='events' && method==='GET') return streamTask(req,res,runner,id);
      if (action==='retry' && method==='POST') return accepted(runner.retry(id));
      if (action==='cancel' && method==='POST') return ok(runner.cancel(id));
    }
    if (resource==='apps') {
      if (method==='POST' && !action && id==='probe') return ok(await probeCustomWebApp(store,body));
      if (method==='POST' && !action && id==='detect') return ok(await detectExistingApps(store));
      if (method==='POST' && !action && id==='adopt') {
        const {mode, ...settings} = body;
        if (mode==='custom') {
          const app = customWebApp(settings);
          const saved = await runner.exclusive([app.id],()=>registerCustomWebApp(store,app));
          return {status:201,body:{app:saved}};
        }
        if (mode==='readonly' && settings.id==='dsh' && Object.keys(settings).length===1)
          return ok(await runner.exclusive([settings.id],()=>adoptReadonly(store,settings.id)));
        throw httpError(400,'INVALID_ADOPTION','请选择已有 DSH 或自建网页的接入方式，并核对提交的信息');
      }
      const app = findApp(store,id);
      if (action==='storage' && method==='PATCH') {
        if (!body || Object.keys(body).some(key=>!['dataRoot','confirmRestart','background'].includes(key)) || typeof body.dataRoot!=='string' ||
            (body.confirmRestart!==undefined && typeof body.confirmRestart!=='boolean') ||
            (body.background!==undefined && typeof body.background!=='boolean'))
          throw httpError(400,'INVALID_STORAGE_PATH','请选择应用数据目录');
        managed(app);
        const target=dataSelection(store,body.dataRoot);
        const options={dataRoot:target.path,volumeId:target.volume.id,confirmRestart:body.confirmRestart===true,
          sourceWorkspaceDir:app.runtime.workspaceDir,instanceCreatedAt:app.createdAt};
        if (body.background) {
          if (!options.confirmRestart && app.desiredState==='running' && !atMigrationTarget(app,options))
            throw httpError(409,'RESTART_REQUIRED','切换文件夹需要暂时停止并重新启动应用，请确认后继续');
          return accepted(runner.run('migrate',id,options));
        }
        return ok(await runner.exclusive([id],()=>migrate(id,options)));
      }
      if (action==='takeover' && method==='POST') return ok(await runner.exclusive([id],()=>takeoverLegacyDsh(store,id)));
      if (action==='logs' && method==='GET') { managed(app); return ok({logs:supervisor.logs(id)}); }
      if (method==='DELETE' && !action) {
        if (app.managementMode !== 'managed') {
          await runner.exclusive([id],()=>{
            store.update(({apps})=>{
              const index=apps.findIndex(a=>a.id===id);
              if (index < 0 || apps[index].managementMode !== app.managementMode || apps[index].createdAt !== app.createdAt)
                throw httpError(409,'INSTANCE_CHANGED','应用登记已变化，请刷新后重试');
              apps.splice(index,1);
            });
          });
          return ok({ok:true});
        }
        if (body.purgeData===true && body.confirmAppName!==app.name) throw httpError(400,'CONFIRM_NAME','请输入完整应用名称确认清除数据');
        return accepted(runner.run('uninstall',id,{purgeData:body.purgeData===true,confirmAppName:body.confirmAppName}));
      }
      if (method==='POST' && ['upgrade','rollback'].includes(action)) {
        managed(app);
        if (action==='upgrade' && body.fromVersion!==undefined)
          return accepted(runner.run(action,id,{version:body.version,fromVersion:body.fromVersion}));
        const versions = action === 'rollback' ? app.previousVersions : catalog().find(t=>t.id===app.templateId)?.versions.map(v=>v.version);
        if ((action==='upgrade' || body.version !== undefined) && !versions?.includes(body.version)) throw httpError(400,'INVALID_VERSION','请选择可用版本');
        return accepted(runner.run(action,id,{version:body.version}));
      }
      if (method==='POST' && ['start','stop','restart'].includes(action)) {
        managed(app);
        return ok(await runner.exclusive([id],async ()=>{
          if (action!=='start') await supervisor.stop(id);
          if (action!=='stop') await supervisor.start(app);
          const state=supervisor.status(id);
          store.update(({apps})=>{
            const item=apps.find(a=>a.id===id);
            item.desiredState = action==='stop' ? 'stopped' : 'running';
            item.runtime.activeTrustedHosts=state.activeTrustedHosts || [];
          });
          return state;
        }));
      }
    }
    if (resource==='routes' && validId(id) && action==='mobile-verify' && method==='POST') {
      return ok(await runner.exclusive([id],async ()=>{
        const app=findApp(store,id);
        if (!app.routing.enabledChannels.mobile) throw httpError(409,'CHANNEL_DISABLED','请先开启手机入口');
        if (app.desiredState==='stopped' || (app.templateId==='custom' && (await runtimeState(app)).state !== 'running'))
          throw httpError(409,'APP_STOPPED','请先启动应用');
        const time=new Date().toISOString(), config=store.config();
        store.update(({apps})=>{
          const a=apps.find(item=>item.id===id);
          a.verification={...a.verification,mobileVerifiedAt:time,mobileVerifiedConfigHash:mobileHash(a,config)};
        });
        return {mobileVerifiedAt:time};
      }));
    }
    throw httpError(404,'NOT_FOUND','找不到该接口');
  }
  return {
    runner, supervisor, telemetry, handle, consoleUpdate, listTemplates:catalog,
    storeMedia:(appId, sha256)=>readStoreMedia(store,appId,sha256,{fetchImpl:overrides.fetchStoreMedia}),
    listApps() {
      const apps=store.apps();
      const templates=apps.some(app=>app.managementMode==='managed') ?
        new Map(catalog().map(template=>[template.id,template])) : new Map();
      return Promise.all(apps.map(async app=>{
        const state=await runtimeState(app);
        const storeUpdate=findStoreUpdate(app,templates.get(app.templateId));
        return {...app,status:state.state,process:state,...(storeUpdate && {storeUpdate})};
      }));
    },
    configure(channels,confirm,storeSettings) {
      if (configuring) throw httpError(409,'CONFIG_BUSY','正在更新入口，请稍后再试');
      if (channels) return changeChannels(channels,null,null,confirm,storeSettings);
      store.update(({config})=>{ config.store = storeSettings; });
    },
    route:(app,patch,confirm)=>changeChannels(store.config().channels,app.id,patch,confirm),
    async recover() {
      await recoverLegacyTakeover(store);
      await installer.recover?.();
      runner.recover();
      // A single broken app should remain inspectable in the console.
      await Promise.allSettled(store.apps().filter(a=>a.managementMode==='managed' && a.autoStart && a.desiredState==='running')
        .map(app=>supervisor.restore(app)));
    },
    async close() { consoleUpdate.close(); await runner.close(); await supervisor.close(); },
  };
}
