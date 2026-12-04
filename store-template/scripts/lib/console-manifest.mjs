export const consoleRepo = 'JiyeHoo/nas-app-relay'
const releaseRoot = 'https://github.com/' + consoleRepo + '/releases/'
export const consoleArchiveLimit = 32 * 1024 * 1024
export const consoleDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
export const stableVersion = value => typeof value === 'string' && /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(value)

export function compareConsoleVersions(a, b) {
  const left = a.split('.').map(Number), right = b.split('.').map(Number)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

export const consoleFilename = version => 'nas-app-relay-console-v' + version + '.tar.gz'
export const consoleTag = version => 'v' + version
export const consoleAssetUrl = version => releaseRoot + 'download/' + consoleTag(version) + '/' + consoleFilename(version)
export const consoleNotesUrl = version => releaseRoot + 'tag/' + consoleTag(version)
const bounded = (value, max) => typeof value === 'string' && value.trim() && value.length <= max

export function validateConsoleEntry(value) {
  const { version, tag, channel, releasedAt, minNodeVersion, pluginHash, breaking, summary, highlights, releaseNotesUrl, artifact } = value ?? {}
  if (!stableVersion(version) || tag !== consoleTag(version) || channel !== 'stable' ||
      typeof releasedAt !== 'string' || releasedAt.length > 32 || !Number.isFinite(Date.parse(releasedAt)) ||
      !stableVersion(minNodeVersion) || !consoleDigest(pluginHash) || typeof breaking !== 'boolean' ||
      !bounded(summary, 512) || !Array.isArray(highlights) || highlights.length > 8 || !highlights.every(item => bounded(item, 240)) ||
      releaseNotesUrl !== consoleNotesUrl(version) || artifact?.format !== 'tar.gz' ||
      artifact.filename !== consoleFilename(version) || artifact.url !== consoleAssetUrl(version) ||
      !consoleDigest(artifact.sha256) || !Number.isSafeInteger(artifact.bytes) || artifact.bytes <= 0 || artifact.bytes > consoleArchiveLimit) {
    throw new Error('应用中心发行清单无效')
  }
  return { version, tag, channel, releasedAt, minNodeVersion, pluginHash, breaking, summary, highlights, releaseNotesUrl,
    artifact: { format: artifact.format, filename: artifact.filename, url: artifact.url, sha256: artifact.sha256, bytes: artifact.bytes } }
}

export function validateConsoleManifest(value) {
  const { schemaVersion, id, name, repo, channels, releases } = value ?? {}
  if (schemaVersion !== 1 || id !== 'nas-app-relay' || !bounded(name, 80) || repo !== consoleRepo ||
      !stableVersion(channels?.stable) || !Array.isArray(releases) || !releases.length || releases.length > 5) {
    throw new Error('应用中心版本索引无效')
  }
  const entries = releases.map(validateConsoleEntry)
  if (new Set(entries.map(entry => entry.version)).size !== entries.length ||
      !entries.some(entry => entry.version === channels.stable) ||
      entries.some(entry => compareConsoleVersions(entry.version, channels.stable) > 0)) {
    throw new Error('应用中心稳定版指针无效')
  }
  return { schemaVersion, id, name, repo, channels: { stable: channels.stable }, releases: entries }
}

export const defaultSelfUpdate = Object.freeze({
  channel: 'stable', checkEnabled: true, autoInstall: false, checkIntervalHours: 12, skippedVersion: '',
})
export function validSelfUpdate(value) {
  return value?.channel === 'stable' && typeof value.checkEnabled === 'boolean' && value.autoInstall === false &&
    Number.isInteger(value.checkIntervalHours) && value.checkIntervalHours >= 1 && value.checkIntervalHours <= 168 &&
    (value.skippedVersion === '' || stableVersion(value.skippedVersion))
}
