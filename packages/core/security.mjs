import { createHmac, timingSafeEqual } from 'node:crypto'

export function safeRequestPath(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/') || /[#\u0000-\u0020\u007f]/.test(raw)) return false
  const first = raw.indexOf('?')
  const path = first < 0 ? raw : raw.slice(0, first)
  if (/\\|%(?:25|2e|2f|5c)|\/\/|(?:^|\/)\.{1,2}(?:\/|$)/i.test(path)) return false
  try {
    if (/[\u0000-\u001f\u007f]/.test(decodeURIComponent(path))) return false
    const params = new URLSearchParams(first < 0 ? '' : raw.slice(first + 1))
    return ![...params.keys()].some(key => key.toLowerCase() === 'token')
  } catch { return false }
}

export function deploymentsByHost(channels) {
  const hosts = new Map()
  for (const channel of ['lan', 'mobile']) {
    const entry = channels?.[channel]
    if (!entry || typeof entry.origin !== 'string') throw new Error('缺少渠道 Origin')
    const { origin, portlessHost } = entry
    const url = new URL(origin)
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) throw new Error('渠道地址须为规范的 HTTP(S) Origin')
    if (portlessHost !== undefined && (!url.port || portlessHost !== url.hostname)) throw new Error('无端口主机别名必须与渠道主机一致')
    const deployment = { channel, origin, authority: url.host, secure: url.protocol === 'https:' }
    for (const name of (portlessHost ? [url.host, portlessHost] : [url.host])) {
      if (hosts.has(name)) throw new Error('渠道主机或别名重复')
      hosts.set(name, deployment)
    }
  }
  return hosts
}

export function originAllowed(req, deployment) {
  if (!deployment || req.headers['sec-fetch-site'] === 'cross-site') return false
  return req.headers.origin === undefined ? ['GET', 'HEAD'].includes(req.method) : req.headers.origin === deployment.origin
}

export function safeEqual(one, two) {
  if (typeof one !== 'string' || typeof two !== 'string') return false
  const left = Buffer.from(one), right = Buffer.from(two)
  return left.length === right.length && timingSafeEqual(left, right)
}

const sessionTtl = 12 * 3600 * 1000
function signature(key, payload) { return createHmac('sha256', key).update(payload).digest('base64url') }

export function signSession(secret, scope, { now = Date.now(), ttl = sessionTtl } = {}) {
  const payload = Buffer.from(JSON.stringify({ sub: scope, iat: now, exp: now + ttl, v: 1 })).toString('base64url')
  return payload + '.' + signature(secret, payload)
}

export function verifySession(secret, scope, token, { now = Date.now() } = {}) {
  if (typeof token !== 'string' || token.length > 2048) return false
  const parts = token.split('.')
  if (parts.length !== 2 || !safeEqual(signature(secret, parts[0]), parts[1])) return false
  try {
    const data = JSON.parse(Buffer.from(parts[0], 'base64url').toString())
    return data?.v === 1 && data.sub === scope && Number.isSafeInteger(data.iat) && Number.isSafeInteger(data.exp) &&
      data.iat <= now && now < data.exp && data.exp - data.iat <= sessionTtl
  } catch { return false }
}
