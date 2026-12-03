import { serviceHomePath, webStatusReady } from './custom-web-app.mjs';
import { resolveGenericReadiness } from './runtime/process-supervisor.mjs';

// Probe the same HTTP paths a browser uses. Never follow redirects or send a credential.
async function probe(url, options = {}) {
  try {
    const response = await fetch(url, {redirect: 'manual', signal: AbortSignal.timeout(3000), ...options});
    await response.body?.cancel();
    return {status: response.status, revision: response.headers.get('x-relay-revision')};
  } catch {
    return {status: 0, revision: null};
  }
}

function result(id, label, pass, detail) {
  return {id, label, status: pass ? 'pass' : 'fail', detail};
}

export async function checkAppRoute(store, app) {
  const snapshot = store.routes(), config = store.config();
  const external = app.managementMode === 'external-readonly';
  const channels = app.routing.enabledChannels;
  const origin = config.channels.lan.origin;
  const host = app.runtime.bindHost === '::1' ? '[::1]' : '127.0.0.1';
  const legacy = external || app.routing.legacyAlias === '/openclaw/dsh';
  const appLogin = app.routing.authMode === 'app-native-only';
  const login = legacy && external ? '/openclaw/dsh-connect' : '/openclaw/relay-auth/connect/' + app.id;
  const readiness = app.runtime.wrapper === 'generic-process' ? resolveGenericReadiness(app) : null;
  const [service, gateway, auth, lan] = await Promise.all([
    probe(`http://${host}:${app.runtime.port}${readiness?.path ?? serviceHomePath(app)}`),
    probe(origin + '/openclaw/console/login'),
    appLogin ? null : probe(origin + login, {method: 'POST', headers: {Origin: origin}}),
    channels.lan ? probe(origin + app.routing.mountPath + '/', {headers: {Origin: origin, Accept: 'text/html'}}) : null,
  ]);
  const active = snapshot.apps.find(route => route.appId === app.id);
  const native = app.routing.authMode === 'dsh-token-exchange';
  const mobileTrusted = !native || app.runtime.activeTrustedHosts?.includes(new URL(config.channels.mobile.origin).host);
  const verified = app.verification?.mobileVerifiedAt;
  let serviceReady = service.status > 0 && service.status < 500;
  if (native) serviceReady = app.managementMode === 'managed' ? [200, 401].includes(service.status) : service.status === 401;
  if (app.templateId === 'custom') serviceReady = webStatusReady(service.status);
  if (readiness) serviceReady = readiness.expectedStatuses.includes(service.status);
  const steps = [
    result('service', '目标服务存活', serviceReady,
      service.status ? 'HTTP ' + service.status : '无法连接本机服务'),
    external ? {id:'plugin', label:'统一插件热配置', status:'skipped', detail:'当前入口由旧插件管理'} :
      result('plugin', '统一插件热配置', !!active && gateway.revision === String(snapshot.revision),
        `期望 #${snapshot.revision}，网关 ${gateway.revision ? '#' + gateway.revision : '未确认'}`),
    appLogin ? {id:'auth',label:'应用登录保护',status:'skipped',detail:'使用应用自带的登录页，请在浏览器确认登录保护'} :
      result('auth', '网关鉴权', auth.status === 401, '未登录请求 ' + (auth.status || '未连通')),
    lan ? result('lan', '局域网入口', appLogin ? (lan.status >= 200 && lan.status < 400 || ([401,403].includes(lan.status) && service.status === lan.status)) :
      [200, 303].includes(lan.status), 'HTTP ' + (lan.status || '未连通')) :
      {id:'lan', label:'局域网入口', status:'skipped', detail:'已停用'},
    {id:'mobile', label:'手机入口', status: !channels.mobile ? 'skipped' : verified ? 'pass' : 'pending',
      detail: !channels.mobile ? '已停用' : verified ? '已记录真机验证 ' + verified :
        external ? '由外部插件管理，待真机验证' : active?.enabledChannels.mobile && mobileTrusted ? '服务端已配置，待真机验证' : '请检查转发与受信任主机'},
  ];
  return {checkedAt: new Date().toISOString(), steps};
}
