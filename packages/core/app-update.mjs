import { supportsStrategy } from './template-loader.mjs'

const versionPattern = /^(\d+)\.(\d+)\.(\d+)(?:-([a-z0-9.-]+))?$/
const numeric = /^\d+$/

function parseVersion(value) {
  if (typeof value !== 'string' || value.length > 64) return null
  const match = versionPattern.exec(value)
  if (!match) return null
  return { core: match.slice(1, 4).map(BigInt), prerelease: match[4]?.split('.') }
}

export const validStoreVersion = value => parseVersion(value) !== null

function compare(left, right) {
  return left === right ? 0 : left < right ? -1 : 1
}

function compareVersions(left, right) {
  for (let index = 0; index < 3; index++) {
    const difference = compare(left.core[index], right.core[index])
    if (difference) return difference
  }
  const a = left.prerelease, b = right.prerelease
  if (!a || !b) return compare(!a, !b)
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const x = a[index], y = b[index]
    const xNumber = numeric.test(x), yNumber = numeric.test(y)
    if (xNumber !== yNumber) return xNumber ? -1 : 1
    const difference = xNumber ? compare(BigInt(x), BigInt(y)) : compare(x, y)
    if (difference) return difference
  }
  return compare(a.length, b.length)
}

export function findStoreUpdate(app, template, device = process) {
  if (app?.managementMode !== 'managed' || !template?.compatible || template.id !== app.templateId ||
      (template.supportedArch && !template.supportedArch.includes(device.arch)) ||
      template.runtime?.wrapper !== (app.runtime?.wrapper ?? 'dsh-launcher')) return
  const current = parseVersion(app.currentVersion)
  if (!current) return
  let latest = current, update
  for (const release of template.versions) {
    const candidate = parseVersion(release.version)
    if (!candidate || (!current.prerelease && candidate.prerelease) ||
        compareVersions(candidate, latest) <= 0 ||
        !release.strategies.some(strategy => supportsStrategy(strategy, device))) continue
    latest = candidate
    update = { version: release.version }
  }
  return update
}
