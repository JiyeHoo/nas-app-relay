import { Agent, get } from 'node:http'
import { randomBytes } from 'node:crypto'
import { validId } from './paths.mjs'
import { safeRequestPath } from './security.mjs'
import { readOpenClawServicePorts } from './openclaw-config.mjs'

const homeLimit = 64 * 1024
const direct = new Agent({ keepAlive: false })
const icons = new Set(['assistant', 'dsh', 'files', 'notes', 'monitor', 'custom', 'media', 'terminal'])
const reserved = new Set([2375, 2376, 2379, 2380, 6443, 9222, 9229, 10250, 10255])
const fault = (status, code, message) => Object.assign(new Error(message), { status, code })
const unavailable = () => fault(422, 'WEB_APP_UNAVAILABLE', '该端口没有可访问的网页，请确认应用已启动并核对端口号')
const only = (object, keys) => object && typeof object === 'object' && !Array.isArray(object) &&
  Object.keys(object).every(key => keys.includes(key))

export const webStatusReady = status => status >= 200 && status < 400 || status === 401 || status === 403

export function serviceHomePath(app) {
  return app.templateId === 'custom' && app.routing.stripPrefix === false ? app.routing.mountPath + '/' : '/'
}

function requirePort(port) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw fault(400, 'INVALID_PORT', '请填写 1024 至 65535 之间的一个本机端口号')
}

function platformPorts(config) {
  try { return readOpenClawServicePorts(config.openclaw.configPath) }
  catch { throw fault(503, 'PLATFORM_PORTS_UNAVAILABLE', '暂时无法核对平台保留端口，请检查 OpenClaw 配置后重试') }
}

function requireAvailable(port, config, apps, platform) {
  const ingress = Object.values(config.channels).map(channel => Number(new URL(channel.origin).port))
  const envGateway = process.env.OPENCLAW_GATEWAY_PORT?.match(/(?:^|:)(\d+)$/)?.[1]
  const gateways = [18789, Number(envGateway), Number(platform.gateway)].filter(Boolean)
  const platformPort = gateways.some(gateway => port === gateway || port === gateway + 2 || port === gateway + 3 ||
    (port >= gateway + 11 && port <= gateway + 110))
  if (port === config.daemon.port || ingress.includes(port) || reserved.has(port) || platformPort ||
      platform.cdp?.includes(port) || (port >= platform.cdpStart && port < platform.cdpStart + 100) ||
      port === platform.legacy)
    throw fault(409, 'RESERVED_PORT', '该端口由平台或原有 DSH 使用，请填写自建网页的服务端口')
  if (apps.some(app => app.runtime?.port === port))
    throw fault(409, 'PORT_IN_USE', '这个服务已关联到首页，可直接管理已登记的应用')
}

function hasRootAssets(html, mount) {
  const tags = html.replace(/<!--[\s\S]*?(?:-->|$)/g, '').matchAll(/<(script|link|base|img|source)\b([^<>]*)>/gi)
  for (const [, tag, attributes] of tags) {
    const kind = tag.toLowerCase()
    for (const [, key, double, single, bare] of attributes.matchAll(/(?:^|\s)([^\s=/'"<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s'"=<>`]+))/g)) {
      const attr = key.toLowerCase()
      const srcset = attr === 'srcset' && (kind === 'img' || kind === 'source')
      if (!srcset && attr !== (kind === 'link' || kind === 'base' ? 'href' : 'src')) continue
      const value = (double ?? single ?? bare).trim()
      const urls = srcset ? value.split(',').map(entry => entry.trim().split(/\s+/, 1)[0]) : [value]
      for (const url of urls) {
        if (!/^\/(?!\/)/.test(url)) continue
        const underApp = mount ? url === mount || url.startsWith(mount + '/') : /^\/openclaw\/apps\/[a-z][a-z0-9-]*\//.test(url)
        if (!underApp) return true
      }
    }
  }
  return false
}

function inspectHome(port, {mount, path = '/', allowMissing = false, signal = AbortSignal.timeout(3000)} = {}) {
  return new Promise((resolve, reject) => {
    const req = get({ hostname:'127.0.0.1', port, path, agent:direct, maxHeaderSize:16 * 1024,
      headers: { Accept:'text/html', 'Accept-Encoding':'identity' }, signal }, res => {
      const httpStatus = res.statusCode
      if (!webStatusReady(httpStatus) && !(allowMissing && httpStatus === 404)) {
        reject(unavailable())
        res.destroy()
        return
      }
      const finish = warnings => {
        resolve({port, httpStatus, reachable:true, warnings})
        res.destroy()
      }
      const html = /^text\/html(?:\s*;|\s*$)/i.test(res.headers['content-type'] ?? '')
      if (!html || httpStatus >= 300 || (res.headers['content-encoding'] ?? 'identity') !== 'identity') {
        return finish([{code:'SUBPATH_NOT_CHECKED',message:'服务已响应，当前首页未提供可检查的网页内容。接入后请打开应用检查显示。'}])
      }
      const chunks = []
      let size = 0
      const checkHtml = () => {
        const warnings = hasRootAssets(Buffer.concat(chunks, size).toString('utf8'), mount) ? [{
          code:'SUBPATH_ABSOLUTE_ASSETS_WARNING',
          message:'这个网页使用了网站根目录地址。若打开后样式缺失或白屏，请为应用配置 BASE_URL 并选择保留访问前缀。',
        }] : []
        finish(warnings)
      }
      res.on('data', chunk => {
        const part = chunk.subarray(0, homeLimit - size)
        chunks.push(part)
        size += part.length
        if (size === homeLimit) checkHtml()
      })
      res.once('end', checkHtml)
      res.once('error', () => reject(unavailable()))
    })
    req.once('upgrade', (_res, socket) => { socket.destroy(); reject(unavailable()) })
    req.once('error', () => reject(unavailable()))
  })
}

export async function probeCustomWebApp(store, body) {
  if (!only(body, ['port','slug'])) throw fault(400, 'INVALID_FIELDS', '请填写本机端口号与访问短标识')
  if (body.slug !== undefined && !validId(body.slug)) throw fault(400, 'INVALID_SLUG', '访问短标识无效')
  requirePort(body.port)
  const config = store.config()
  requireAvailable(body.port, config, store.apps(), platformPorts(config))
  const mount = body.slug ? '/openclaw/apps/' + body.slug : undefined
  const signal = AbortSignal.timeout(3000)
  const root = await inspectHome(body.port, {mount, signal, allowMissing:!!mount})
  if (root.httpStatus !== 404) return root
  // Only try the exact user-selected mount. Never follow a URL from the upstream.
  const mounted = await inspectHome(body.port, {mount, path:mount + '/', signal})
  return {...mounted, recommendedKeepPrefix:true}
}

export function customWebApp(body) {
  if (!only(body, ['name','slug','port','icon','authMode','keepPrefix','enabledChannels','websocketPaths']))
    throw fault(400, 'INVALID_FIELDS', '自建应用设置包含无效字段')
  const { slug, port, icon = 'custom', authMode = 'relay-gateway-session', keepPrefix = false,
    enabledChannels = {lan:true, mobile:false}, websocketPaths = [] } = body
  const name = typeof body.name === 'string' && body.name.trim()
  if (!name || name.length > 80 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name))
    throw fault(400, 'INVALID_NAME', '请填写不超过 80 字的应用名称')
  if (!validId(slug) || slug === 'relay-system-config')
    throw fault(400, 'INVALID_SLUG', '访问短标识需以小写字母开头，仅含小写字母、数字和短横线')
  requirePort(port)
  if (!icons.has(icon) || !['relay-gateway-session','app-native-only'].includes(authMode) || typeof keepPrefix !== 'boolean')
    throw fault(400, 'INVALID_OPTIONS', '请核对应用图标、登录方式与访问前缀设置')
  if (!only(enabledChannels, ['lan','mobile']) || !['lan','mobile'].every(k => typeof enabledChannels[k] === 'boolean'))
    throw fault(400, 'INVALID_CHANNEL', '请确认电脑与手机入口的开启状态')
  if (!Array.isArray(websocketPaths) || websocketPaths.length > 32 || websocketPaths.some(path =>
    typeof path !== 'string' || path.length > 256 || !safeRequestPath(path) || /[?*]/.test(path)) ||
    new Set(websocketPaths).size !== websocketPaths.length)
    throw fault(400, 'INVALID_WS_PATHS', '实时连接须使用不含通配符和查询参数的独立路径')
  return {id:slug, name, icon, templateId:'custom', managementMode:'relay-only', desiredState:'external',
    autoStart:false, currentVersion:null, previousVersions:[], runtime:{adapter:'external',bindHost:'127.0.0.1',port},
    routing:{slug, mountPath:'/openclaw/apps/' + slug, authMode, stripPrefix:!keepPrefix, websocketPaths, enabledChannels},
    verification:{mobileVerifiedAt:null,mobileVerifiedConfigHash:null,lastRouteCheck:null}}
}

export async function registerCustomWebApp(store, app) {
  const platform = platformPorts(store.config())
  function check(config, apps) {
    if (apps.some(other => other.id === app.id || other.routing?.slug === app.routing.slug))
      throw fault(409, 'APP_EXISTS', '这个访问短标识已被使用，请换一个')
    requireAvailable(app.runtime.port, config, apps, platform)
  }
  check(store.config(), store.apps())
  await inspectHome(app.runtime.port, {mount:app.routing.mountPath, path:serviceHomePath(app)})
  return store.update(({ config, apps }) => {
    check(config, apps)
    app.routing.sessionNamespace = randomBytes(16).toString('hex')
    app.createdAt = app.updatedAt = new Date().toISOString()
    apps.push(app)
    return app
  })
}
