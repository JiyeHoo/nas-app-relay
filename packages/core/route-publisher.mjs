import { isAbsolute } from 'node:path'
import { validId } from './paths.mjs'
import { deploymentsByHost, safeRequestPath } from './security.mjs'

export function validateTarget(host, port) {
  if (!['127.0.0.1', '::1'].includes(host) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('转发目标须为回环地址和 1024 至 65535 端口')
  }
}

export function validateRoutes(snapshot) {
  if (snapshot?.schemaVersion !== 1 || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 1 ||
      !Array.isArray(snapshot.apps)) throw new Error('无效的路由快照格式')
  const { daemonTarget, channels } = snapshot
  validateTarget(daemonTarget?.host, daemonTarget?.port)
  deploymentsByHost(channels)
  const ids = new Set(), slugs = new Set()
  let hasLegacy = false
  for (const route of snapshot.apps) {
    if (!validId(route?.appId) || !validId(route.slug) || ids.has(route.appId) || slugs.has(route.slug)) {
      throw new Error('应用 ID 或入口 slug 不合法或重复')
    }
    ids.add(route.appId)
    slugs.add(route.slug)
    if (route.mountPath !== '/openclaw/apps/' + route.slug) throw new Error('应用入口前缀不合法')
    validateTarget(route.upstreamHost, route.upstreamPort)
    if (route.upstreamPort === daemonTarget.port) throw new Error('应用不可转发至控制面端口')
    if (!['dsh-token-exchange', 'relay-gateway-session', 'app-native-only'].includes(route.authMode)) throw new Error('不支持此鉴权方式')
    if (route.sessionNamespace !== undefined && (typeof route.sessionNamespace !== 'string' ||
        !/^[0-9a-f]{32}$/.test(route.sessionNamespace))) throw new Error('应用会话标识不合法')
    if (route.authMode === 'dsh-token-exchange' && (!isAbsolute(route.launchTokenFile ?? '') ||
        (route.cookiePrefix != null && route.cookiePrefix !== 'dsh-auth-'))) throw new Error('DSH 原生凭据配置无效')
    if (route.legacyAlias != null) {
      if (hasLegacy || route.legacyAlias !== '/openclaw/dsh' || route.authMode !== 'dsh-token-exchange') throw new Error('原 DSH 入口冲突')
      hasLegacy = true
    }
    if (!['lan', 'mobile'].every(key => typeof route.enabledChannels?.[key] === 'boolean') ||
        typeof route.stripPrefix !== 'boolean') throw new Error('入口渠道或前缀设置无效')
    if (!Array.isArray(route.websocketPaths) || route.websocketPaths.some(path =>
      !safeRequestPath(path) || path.includes('?'))) throw new Error('WebSocket 路径无效')
    if (route.timeoutMs !== undefined && (!Number.isInteger(route.timeoutMs) || route.timeoutMs < 1000 || route.timeoutMs > 300000)) throw new Error('超时须为 1000 至 300000 毫秒')
  }
  return snapshot
}

export function buildRoutes(config, apps, revision, updatedAt) {
  const routes = apps.filter(app => app.managementMode !== 'external-readonly').map(app => {
    const { slug, mountPath, legacyAlias, authMode, sessionNamespace, stripPrefix, cookiePrefix, websocketPaths, enabledChannels, timeoutMs } = app.routing
    return { appId: app.id, slug, mountPath, legacyAlias, authMode, sessionNamespace, stripPrefix, cookiePrefix,
      websocketPaths, enabledChannels, timeoutMs, upstreamHost: app.runtime.bindHost, upstreamPort: app.runtime.port,
      launchTokenFile: authMode === 'dsh-token-exchange' ? app.runtime.launchTokenFile : undefined }
  })
  return validateRoutes({ schemaVersion: 1, revision, updatedAt,
    daemonTarget: { host: config.daemon.bindHost, port: config.daemon.port }, channels: config.channels, apps: routes })
}
