import { checkAppRoute } from '../core/route-checker.mjs';
import { createTelemetry } from '../core/telemetry.mjs';
import { doctor } from '../core/doctor.mjs';
import { importArtifact } from '../core/artifact-cache.mjs';
import { validateStoreConfig } from '../core/store-urls.mjs';
import { readStoreMedia } from '../core/store-media.mjs';
import {browseStorage, makeStorageDir, setDefaultStorage} from '../core/storage.mjs';
import {readStorageStatus} from '../core/storage-monitor.mjs';

const systemTelemetry = createTelemetry(() => []);

export function httpError(status, code, message) {
  return Object.assign(new Error(message), {status, code});
}

export function findApp(store, id) {
  const app = store.apps().find(item => item.id === id);
  if (!app) throw httpError(404, 'APP_NOT_FOUND', '找不到该应用');
  return app;
}

function requireFields(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.includes(key)))
    throw httpError(400, 'INVALID_FIELDS', '提交的配置字段无效');
}

function validateChannelPatch(body, config) {
  requireFields(body.channels, ['mobile', 'lan']);
  const channels = structuredClone(config.channels);
  for (const [name, value] of Object.entries(body.channels)) {
    requireFields(value, ['origin', 'portlessHost']);
    const {origin, portlessHost} = value;
    let url;
    try { url = new URL(origin); } catch { /* validated below */ }
    if (!url || !['http:', 'https:'].includes(url.protocol) || origin !== url.origin ||
        (portlessHost && (!url.port || url.hostname !== portlessHost)))
      throw httpError(400, 'INVALID_ORIGIN', 'Origin 需含协议和实际端口，省略端口的 Host 须与主机名一致');
    channels[name] = portlessHost ? {origin, portlessHost} : {origin};
  }
  const hosts = Object.values(channels).flatMap(({origin, portlessHost}) => [new URL(origin).host, ...(portlessHost ? [portlessHost] : [])]);
  if (new Set(hosts).size !== hosts.length)
    throw httpError(400, 'CHANNEL_CONFLICT', '两个渠道的 Host 不能重复');
  return channels;
}

export async function handleApi(ctx) {
  const { store, services, req, res, pathname, body } = ctx;
  const method = req.method;
  const media = /^\/store-media\/([a-z][a-z0-9-]{0,62})\/([a-f0-9]{64})$/.exec(pathname);
  if (media && (method === 'GET' || method === 'HEAD')) {
    const { type, bytes } = await (services.storeMedia?.(media[1], media[2]) ?? readStoreMedia(store, media[1], media[2]));
    res.writeHead(200, {
      'Content-Type': type, 'Content-Length': bytes.length, 'Cross-Origin-Resource-Policy': 'same-origin',
    });
    res.end(method === 'HEAD' ? undefined : bytes);
    return;
  }
  if (pathname === '/system/self-update' || pathname.startsWith('/system/self-update/')) {
    const updater = services.consoleUpdate;
    if (!updater) throw httpError(404,'NOT_FOUND','找不到该接口');
    if (method === 'GET' && [ '/system/self-update', '/system/self-update/status' ].includes(pathname)) {
      return {body:updater.status(req.headers['x-relay-plugin-hash'])};
    }
    if (method === 'POST' && pathname === '/system/self-update/check') {
      return {body:await updater.check(true)};
    }
    if (method === 'PATCH' && pathname === '/system/self-update/config') {
      return {body:updater.configure(body)};
    }
    if (method === 'POST' && [ '/system/self-update/apply', '/system/self-update/rollback' ].includes(pathname)) {
      return {status:202,body:updater.start(pathname.endsWith('/rollback') ? 'rollback' : 'upgrade',body)};
    }
    throw httpError(404,'NOT_FOUND','找不到该接口');
  }
  if (pathname === '/system/storage') {
    if (method === 'GET') return {body:await readStorageStatus(store)};
    if (method === 'PATCH') {
      requireFields(body,['defaultDataRoot']);
      return {body:setDefaultStorage(store,body.defaultDataRoot)};
    }
  }
  if (method === 'GET' && pathname === '/system/storage/browse') return {body:browseStorage(store,ctx.query.get('path'))};
  if (method === 'POST' && pathname === '/system/storage/mkdir') {
    requireFields(body,['path','name']);
    return {body:makeStorageDir(store,body.path,body.name)};
  }
  if (method === 'GET' && pathname === '/system/telemetry') return {body: await (services.telemetry || systemTelemetry)()};
  if (method === 'GET' && pathname === '/system/doctor') return {body: await doctor(store)};
  if (method === 'POST' && pathname === '/artifacts/import') {
    requireFields(body, ['templateId','version','strategy','sha256','sourcePath']);
    const templates = services.listTemplates?.();
    return {body: await importArtifact(store.root,body,templates,store)};
  }
  if (method === 'GET' && pathname === '/system/config') return {body: {...store.config(),relayRoot:store.root}};
  if (method === 'PATCH' && pathname === '/system/config') {
    requireFields(body, ['channels', 'confirmRestart', 'store']);
    if (body.channels === undefined && body.store === undefined)
      throw httpError(400, 'INVALID_FIELDS', '请选择要更新的设置');
    const current = store.config();
    const channels = body.channels === undefined ? undefined : validateChannelPatch(body, current);
    let storeSettings;
    if (body.store !== undefined) {
      requireFields(body.store, ['registryUrl', 'githubMirrorPrefix']);
      try { storeSettings = validateStoreConfig({...current.store, ...body.store}); }
      catch (error) { throw httpError(400, 'INVALID_STORE_CONFIG', error.message); }
    }
    if (services.configure) await services.configure(channels, body.confirmRestart === true, storeSettings);
    else store.update(({config}) => {
      if (channels) config.channels = channels;
      if (storeSettings) config.store = storeSettings;
    });
    return {body: {...store.config(),relayRoot:store.root}};
  }
  if (method === 'POST' && pathname === '/auth/logout') {
    res.setHeader('Set-Cookie', 'nas-relay-console-sess=; Max-Age=0; Path=/openclaw/console/; HttpOnly; SameSite=Strict');
    return {body: {ok: true}};
  }
  if (method === 'GET' && pathname === '/apps')
    return {body: {apps: services.listApps ? await services.listApps() : store.apps()}};
  if (method === 'GET' && pathname === '/routes') return {body: store.routes()};

  const check = /^\/routes\/([a-z][a-z0-9-]*)\/check$/.exec(pathname);
  if (check && method === 'POST') {
    const report = await checkAppRoute(store, findApp(store, check[1]));
    store.update(({apps}) => {
      const app = apps.find(item => item.id === check[1]);
      if (app) (app.verification ??= {}).lastRouteCheck = report;
    });
    return {body: report};
  }

  const match = /^\/routes\/([a-z][a-z0-9-]*)$/.exec(pathname);
  if (method === 'PATCH' && match) {
    const app = findApp(store, match[1]);
    if (app.managementMode === 'external-readonly') throw httpError(409, 'EXTERNAL_READONLY', app.external?.takeoverReason || '请先接管外部应用的转发');
    requireFields(body, ['enabledChannels', 'confirmRestart']);
    requireFields(body.enabledChannels, ['lan', 'mobile']);
    if (!Object.keys(body.enabledChannels).length || Object.values(body.enabledChannels).some(value => typeof value !== 'boolean'))
      throw httpError(400, 'INVALID_CHANNEL', '渠道开关必须指定启用或停用');
    if (services.route) await services.route(app, body.enabledChannels, body.confirmRestart === true);
    else store.update(({apps}) => { Object.assign(apps.find(item => item.id === app.id).routing.enabledChannels, body.enabledChannels); });
    return {body: findApp(store, app.id)};
  }
  if (services.handle) return services.handle(ctx);
  throw httpError(404, 'NOT_FOUND', '找不到该接口');
}
