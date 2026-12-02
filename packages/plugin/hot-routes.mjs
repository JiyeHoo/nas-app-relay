import { statSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { readPrivate } from '../core/atomic-fs.mjs'
import { deploymentsByHost } from '../core/security.mjs'
import { validateRoutes } from '../core/route-publisher.mjs'

export function hotRoutes(root, { warn = console.warn, interval = 250 } = {}) {
  const file = join(root, 'state', 'routes.json')
  let snapshot
  let lastCheck = -Infinity
  let lastFile
  let warned = false

  return function getSnapshot() {
    const now = performance.now()
    if (now - lastCheck < interval) return snapshot
    lastCheck = now
    try {
      const stats = statSync(file, { bigint: true })
      const fingerprint = [stats.ino, stats.mtimeNs, stats.ctimeNs, stats.size].join('/')
      if (lastFile === fingerprint) return snapshot
      const routes = JSON.parse(readPrivate(file))
      validateRoutes(routes)
      snapshot = {
        ...routes,
        hosts: deploymentsByHost(routes.channels),
        byId: new Map(routes.apps.map(app => [app.appId, app])),
        bySlug: new Map(routes.apps.map(app => [app.slug, app])),
        legacy: routes.apps.find(app => app.legacyAlias === '/openclaw/dsh'),
      }
      lastFile = fingerprint
      warned = false
    } catch {
      if (!warned) warn('nas-app-relay: routes.json unavailable or invalid; retaining the last valid configuration')
      warned = true
    }
    return snapshot
  }
}
