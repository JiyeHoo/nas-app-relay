import { isIP } from 'node:net'

export const DEFAULT_STORE_CONFIG = Object.freeze({
  registryUrl: 'https://raw.githubusercontent.com/JiyeHoo/nas-app-store/main/index.json',
  githubMirrorPrefix: '',
})

const artifactHosts = new Set(['registry.npmjs.org', 'files.pythonhosted.org'])
const downloadHosts = new Set([
  ...artifactHosts, 'github.com', 'raw.githubusercontent.com',
  'objects.githubusercontent.com', 'release-assets.githubusercontent.com',
])

export function publicHttpsUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || !/^https:\/\//i.test(value) || /[\s\u0000-\u001f\u007f\\]/.test(value)) {
    throw new Error('商店与制品地址须为 HTTPS URL')
  }
  const url = URL.parse(value)
  const host = url?.hostname
  if (!url || url.username || url.password || value.includes('#') || isIP(host) ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host) ||
      /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(host)) {
    throw new Error('商店与制品地址须使用公网 HTTPS 域名')
  }
  return url
}

function registryHost(host) {
  return host === 'github.com' || host === 'raw.githubusercontent.com' || host.endsWith('.github.io')
}

export function assertRegistryUrl(value) {
  const url = publicHttpsUrl(value)
  if (url.port || !registryHost(url.hostname)) throw new Error('商店源须使用 GitHub、GitHub Raw 或 GitHub Pages 地址')
  return url
}

export function assertMirrorPrefix(value) {
  const url = publicHttpsUrl(value)
  if (value.includes('?')) throw new Error('GitHub 下载加速前缀不能包含查询参数')
  return url
}

export function validateStoreConfig(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      Object.keys(settings).some(key => !Object.hasOwn(DEFAULT_STORE_CONFIG, key))) throw new Error('应用商店设置无效')
  const { registryUrl, githubMirrorPrefix } = settings
  assertRegistryUrl(registryUrl)
  if (githubMirrorPrefix !== '') assertMirrorPrefix(githubMirrorPrefix)
  return settings
}

export function assertArtifactUrl(value) {
  const url = publicHttpsUrl(value)
  const release = url.hostname === 'github.com' &&
    /^\/[a-z0-9_-]+\/[a-z0-9_.-]+\/releases\/download\/[^/]+\/[^/]+$/i.test(url.pathname)
  if (url.port || (!artifactHosts.has(url.hostname) && !release)) throw new Error('模板缺少可信制品地址')
  return url
}

export function assertTrustedHop(value, { mirrorPrefix, allowRegistry }) {
  const url = publicHttpsUrl(value)
  if (mirrorPrefix && assertMirrorPrefix(mirrorPrefix).origin === url.origin) return url
  if (!url.port && (allowRegistry ? registryHost(url.hostname) : downloadHosts.has(url.hostname))) return url
  throw new Error('下载地址或跳转目标不在受信任的域名范围内')
}

export function mirrorUrl(value, mirrorPrefix) {
  if (!mirrorPrefix) return null
  const url = publicHttpsUrl(value)
  if (!['github.com', 'raw.githubusercontent.com'].includes(url.hostname)) return null
  const prefix = assertMirrorPrefix(mirrorPrefix)
  return prefix.href.replace(/\/+$/, '') + '/' + url.href
}
