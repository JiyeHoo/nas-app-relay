import { closeSync, constants, existsSync, fstatSync, openSync, unlinkSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { Agent, get } from 'node:http';
import { readPrivate, readJson, writeJson, syncDirectory, withFileLock } from './atomic-fs.mjs';
import { buildRoutes, validateTarget } from './route-publisher.mjs';
import { configLockTimeoutMs, configDigest, discoverOpenClawConfig, readOpenClawPlugins, restorePluginBackup, updateOpenClawPlugin } from './openclaw-config.mjs';

const legacyId = 'dsh-native-browser';
const error = (code, message) => Object.assign(new Error(message), {code, status:409});
const receiptPath = store => join(store.root, 'state/legacy-takeover.json');

const direct = new Agent({keepAlive:false});
export async function probeExternalService(host, port, timeout = 1500, path = '/') {
  try {
    validateTarget(host, port);
    if (path !== '/' && !/^\/openclaw\/apps\/[a-z][a-z0-9-]*\/$/.test(path)) return null;
    // Probe only the configured loopback listener, with a fresh socket and no
    // browser credentials, redirect following, upstream proxy or keep-alive.
    return await new Promise(resolve => {
      const req = get({ hostname:host, port, path, agent:direct, signal:AbortSignal.timeout(timeout) }, res => {
        resolve(res.statusCode);
        res.destroy();
      });
      req.once('error', () => resolve(null));
    });
  } catch { return null; }
}

function tokenAvailable(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return false;
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    return st.isFile() && st.nlink === 1 && st.uid === process.getuid() &&
      (st.mode & 0o7777) === 0o600 && [43,44,45].includes(st.size);
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}

const unavailableReason = '原插件未配置可用的 0600 私有交换凭据，当前支持只读登记。转发继续由原插件管理。';

function validOrigin(origin) {
  try { return typeof origin === 'string' && /^https?:\/\//.test(origin) && new URL(origin).origin === origin; }
  catch { return false; }
}

export function legacyDshSettings(plugins) {
  const entry = plugins.entries?.[legacyId], cfg = entry?.config ?? {};
  const active = !!entry && entry.enabled !== false && plugins.enabled !== false &&
    (!plugins.allow?.length || plugins.allow.includes(legacyId)) && !plugins.deny?.includes(legacyId);
  const oldFormat = cfg.browserOrigins === undefined && entry?.enabled === true &&
    Number.isInteger(cfg.upstreamPort) && validOrigin(cfg.browserOrigin) &&
    typeof cfg.allowPortlessLanHost === 'boolean' && typeof cfg.allowAndroidRelay === 'boolean';
  let origins = [];
  if (oldFormat) {
    const url = new URL(cfg.browserOrigin);
    origins = [{origin:cfg.browserOrigin,...(url.port && cfg.allowPortlessLanHost ? {portlessHost:url.hostname} : {})}];
    if (cfg.allowAndroidRelay) origins.push({origin:'http://127.0.0.1:5050',portlessHost:'127.0.0.1'});
  } else if (Array.isArray(cfg.browserOrigins)) {
    origins = cfg.browserOrigins.filter(item => validOrigin(item?.origin)).map(({origin,portlessHost}) =>
      ({origin,...(portlessHost ? {portlessHost} : {})}));
  }
  const port = cfg.upstreamPort ?? (entry ? 3080 : 3089);
  return {active,port,origins,oldFormat,launchTokenFile:cfg.launchTokenFile};
}

export async function detectExistingApps(store) {
  const config = store.config();
  let file = config.openclaw.configPath, plugins = {}, configHash;
  if (!existsSync(file)) {
    try { file = discoverOpenClawConfig(); } catch { /* keep the configured path for diagnostics */ }
  }
  try {
    configHash = configDigest(file);
    plugins = readOpenClawPlugins(file);
  } catch { /* A 401 alone does not identify the service on the loopback port. */ }
  const {active,port,origins,oldFormat,launchTokenFile} = legacyDshSettings(plugins);
  const httpStatus = await probeExternalService('127.0.0.1', port, 2600);
  const fileOk = tokenAvailable(launchTokenFile);
  const diagnostics = {configReadable:!!configHash, legacyEnabled:active, port, httpStatus, privateLaunchToken:fileOk};
  if (!active || httpStatus !== 401 || !origins.length || (!oldFormat && !fileOk)) return {candidates:[], diagnostics};
  const enabledChannels = {};
  for (const [channel, ingress] of Object.entries(config.channels)) enabledChannels[channel] = origins.some(old => old.origin === ingress.origin);
  const candidate = {
    id:'dsh', name:'DeepSeek Harness', templateId:'dsh', managementMode:'external-readonly', desiredState:'external',
    autoStart:false, currentVersion:null, previousVersions:[],
    runtime:{adapter:'external', bindHost:'127.0.0.1', port, ...(fileOk ? {launchTokenFile} : {}), activeTrustedHosts:[]},
    routing:{slug:'dsh',mountPath:'/openclaw/dsh',legacyAlias:null,authMode:'dsh-token-exchange',
      stripPrefix:true,cookiePrefix:'dsh-auth-',websocketPaths:['/api/remote.mux'],enabledChannels},
    verification:{mobileVerifiedAt:null,mobileVerifiedConfigHash:null,modelStatus:'unverified',lastRouteCheck:null},
    external:{pluginId:legacyId,origins,configPath:file,takeoverAvailable:fileOk, ...(!fileOk ? {takeoverReason:unavailableReason} : {})},
  };
  return {candidates:[candidate], diagnostics, configHash};
}

export async function adoptReadonly(store, id = 'dsh') {
  if (id !== 'dsh') throw error('UNKNOWN_CANDIDATE','请选择探测到的 DSH 实例');
  const {candidates} = await detectExistingApps(store);
  const app = candidates[0];
  if (!app) throw error('DSH_NOT_DETECTED','未检测到已启用且登录保护正常的原 DSH 插件');
  return store.update(({apps}) => {
    const existing = apps.find(item => item.id === id);
    if (existing) {
      if (existing.managementMode === 'external-readonly' && existing.runtime.port === app.runtime.port &&
          existing.runtime.launchTokenFile === app.runtime.launchTokenFile) return existing;
      throw error('APP_ID_CONFLICT','该应用 ID 已登记，请核对原实例');
    }
    app.createdAt = app.updatedAt = new Date().toISOString();
    apps.push(app);
    return app;
  });
}

export function recoverLegacyTakeover(store) {
  return withFileLock(store.paths.locks,'legacy-takeover',() => recoverPending(store),configLockTimeoutMs);
}

function recoverPending(store) {
  const path = receiptPath(store);
  if (!existsSync(path)) return;
  const pending = readJson(path);
  const registered = store.apps().find(app => app.id === pending.id);
  if (registered?.managementMode !== 'relay-only') restorePluginBackup(store.root, pending);
  else if (configDigest(pending.configPath) !== pending.after) throw error('TAKEOVER_CONFLICT',
    'OpenClaw 配置在接管期间被其他操作修改，请核对备份 ' + pending.backupPath);
  unlinkSync(path);
  syncDirectory(store.paths.state);
}

export async function takeoverLegacyDsh(store, id = 'dsh') {
  recoverLegacyTakeover(store);
  const original = store.apps().find(a => a.id === id);
  if (!original || original.managementMode !== 'external-readonly' || original.external?.pluginId !== legacyId)
    throw error('READONLY_REQUIRED','请先以只读方式登记已有 DSH');
  const detection = await detectExistingApps(store);
  const found = detection.candidates[0];
  // Read the explicitly configured exchange file only for a requested takeover.
  // Discovery and read-only registration inspect metadata and never open application logs.
  let canExchange = false;
  if (found?.external.takeoverAvailable) {
    try { canExchange = /^[A-Za-z0-9_-]{43}(?:\r?\n)?$/.test(readPrivate(found.runtime.launchTokenFile,46)); }
    catch { /* The launch file may have changed since detection. */ }
  }
  if (found && !canExchange) throw error('TAKEOVER_CREDENTIAL_UNAVAILABLE',unavailableReason);
  if (!found || found.runtime.port !== original.runtime.port || found.runtime.launchTokenFile !== original.runtime.launchTokenFile)
    throw error('DSH_CHANGED','已有服务配置已变化，请重新探测');
  return withFileLock(store.paths.locks,'legacy-takeover',() => applyTakeover(store,id,found,detection.configHash),configLockTimeoutMs);
}

function applyTakeover(store,id,found,configHash) {
  let receipt;
  try {
    const app = store.update(({config,apps}) => {
      const live = apps.find(a => a.id === id);
      if (!live || live.managementMode !== 'external-readonly') throw error('DSH_CHANGED','DSH 登记已变化，请刷新');
      for (const old of found.external.origins) {
        if (!Object.values(config.channels).some(channel => channel.origin === old.origin &&
            (channel.portlessHost || null) === (old.portlessHost || null)))
          throw error('CALIBRATE_ORIGINS','请在「系统设置」核对电脑和手机访问地址，并在高级网络选项中核对省略端口的主机名，再接管原应用');
      }
      Object.assign(live, { managementMode:'relay-only', runtime:found.runtime, external:found.external,
        routing:{...found.routing,mountPath:'/openclaw/apps/' + live.routing.slug,legacyAlias:'/openclaw/dsh'},
        updatedAt:new Date().toISOString() });
      config.openclaw = {...config.openclaw,configPath:found.external.configPath,legacyDshMount:true};
      buildRoutes(config, apps, 1, live.updatedAt); // reject route conflicts before changing the live Gateway configuration
      receipt = updateOpenClawPlugin({ root:store.root,configPath:found.external.configPath,takeover:true,
        expectedDigest:configHash,onValidated:checked => writeJson(receiptPath(store),{...checked,id}) });
      return live;
    });
    recoverPending(store);
    return {app,backupPath:receipt.backupPath,message:'请按设备现有方式重新加载 OpenClaw Gateway，并复查原入口与新入口。'};
  } catch (cause) {
    recoverPending(store);
    throw cause;
  }
}
