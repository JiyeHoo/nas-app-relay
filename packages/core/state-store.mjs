import { existsSync, unlinkSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { initializePaths, validId } from './paths.mjs'
import { readPrivate, writePrivate, readJson, writeJson, withFileLock, syncDirectory } from './atomic-fs.mjs'
import { buildRoutes } from './route-publisher.mjs'
import { DEFAULT_STORE_CONFIG, validateStoreConfig } from './store-urls.mjs'

import { defaultSelfUpdate, validSelfUpdate } from './console-manifest.mjs'

const keys = ['console-session', 'relay-session', 'internal-bridge']

function defaultConfig(options) {
  const lanOrigin = options.lanOrigin || process.env.NAS_RELAY_LAN_ORIGIN || 'http://localhost:8080'
  const lan = new URL(lanOrigin)
  const configPath = options.configPath || process.env.OPENCLAW_CONFIG_PATH || join(homedir(), '.openclaw/openclaw.json')
  return {
    schemaVersion: 1, daemon: { bindHost: '127.0.0.1', port: options.port ?? 3099 },
    portRange: { min: 3080, max: 3199 },
    channels: {
      lan: { origin: lanOrigin, ...(lan.port && lan.hostname !== '127.0.0.1' ? { portlessHost: lan.hostname } : {}) },
      mobile: { origin: 'http://127.0.0.1:5050', portlessHost: '127.0.0.1' },
    },
    openclaw: { configPath, legacyDshMount: false },
    ui: { defaultTheme: 'system' },
    store: { ...DEFAULT_STORE_CONFIG },
    selfUpdate: { ...defaultSelfUpdate },
  }
}

function validateConfig(config) {
  validateStoreConfig(config.store)
  if (!validSelfUpdate(config.selfUpdate)) throw new Error('应用中心更新设置无效')
  if (config.storage !== undefined && (!isAbsolute(config.storage?.defaultDataRoot ?? '') ||
      !/^(?:system|[a-f0-9]{24})$/.test(config.storage?.defaultVolumeId ?? ''))) throw new Error('默认数据盘配置无效')
  const { min, max } = config.portRange ?? {}
  if (config.schemaVersion !== 1 || config.daemon?.bindHost !== '127.0.0.1' ||
      !Number.isInteger(min) || !Number.isInteger(max) || min < 1024 || min > max || max > 65535 ||
      !isAbsolute(config.openclaw?.configPath ?? '') || typeof config.openclaw.legacyDshMount !== 'boolean' ||
      !['light', 'dark', 'system'].includes(config.ui?.defaultTheme)) throw new Error('系统配置格式无效')
}

function validateApps(apps) {
  const ids = new Set()
  for (const app of apps) {
    if (!validId(app?.id) || ids.has(app.id) || !['external-readonly', 'relay-only', 'managed'].includes(app.managementMode)) {
      throw new Error('应用 ID 重复或应用管理配置无效')
    }
    ids.add(app.id)
  }
}

export function createStore(directory, options = {}) {
  const paths = initializePaths(directory)
  const { root, state, locks, secrets } = paths
  const configPath = join(state, 'config.json'), appsPath = join(state, 'apps.json'), routesPath = join(state, 'routes.json')
  const journal = join(state, 'pending.json')
  const locked = fn => withFileLock(locks, 'state', fn)

  function apply({ config, registry, routes, publish = true }) {
    writeJson(configPath, config)
    writeJson(appsPath, registry)
    if (publish) writeJson(routesPath, routes)
    unlinkSync(journal)
    syncDirectory(state)
  }
  function recover() {
    if (existsSync(journal)) apply(readJson(journal))
  }
  function commit(config, apps, revision, previous) {
    validateConfig(config)
    validateApps(apps)
    const updatedAt = new Date().toISOString()
    const candidate = buildRoutes(config, apps, revision, updatedAt)
    const publish = !previous || JSON.stringify(candidate) !== JSON.stringify({
      ...previous, revision: candidate.revision, updatedAt: candidate.updatedAt,
    })
    const routes = publish ? candidate : previous
    const registry = { schemaVersion: 1, revision: routes.revision, routeUpdatedAt: routes.updatedAt, updatedAt, apps }
    const transaction = { config, registry, routes, publish }
    // Validate everything before the journal. Once durable, every recovery rolls
    // forward the same three documents and publishes the gateway snapshot last.
    writeJson(journal, transaction)
    apply(transaction)
  }
  function key(name) {
    if (!keys.includes(name)) throw new Error('未知密钥名称')
    const value = readPrivate(join(secrets, name + '.key'), 65).trimEnd()
    if (!/^[a-f0-9]{64}$/.test(value)) throw new Error('本地密钥格式无效')
    return value
  }
  function readState(path) {
    if (existsSync(journal)) locked(recover)
    return readJson(path)
  }

  locked(() => {
    recover()
    const config = existsSync(configPath) ? readJson(configPath) : defaultConfig(options)
    const migrateSelfUpdate = config.selfUpdate === undefined
    if (migrateSelfUpdate) config.selfUpdate = { ...defaultSelfUpdate }
    const migrateStore = config.store === undefined
    if (migrateStore) config.store = { ...DEFAULT_STORE_CONFIG }
    const registry = existsSync(appsPath) ? readJson(appsPath) : { apps: [], revision: 0 }
    if (!Array.isArray(registry.apps)) throw new Error('应用注册表无效')
    for (const name of keys) {
      const keyPath = join(secrets, name + '.key')
      if (!existsSync(keyPath)) writePrivate(keyPath, randomBytes(32).toString('hex') + '\n')
      key(name)
    }
    validateConfig(config)
    validateApps(registry.apps)
    let routes
    try { routes = readJson(routesPath) } catch (err) {
      if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err
    }
    const revision = registry.revision ?? routes?.revision ?? 0
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('注册表版本无效')
    const expected = buildRoutes(config, registry.apps, Math.max(1, revision), registry.routeUpdatedAt ?? registry.updatedAt)
    if (!routes || !existsSync(configPath) || !existsSync(appsPath) || JSON.stringify(routes) !== JSON.stringify(expected)) {
      commit(config, registry.apps, revision + 1)
    } else if (migrateStore || migrateSelfUpdate) {
      commit(config, registry.apps, revision + 1, routes)
    }
  })

  function update(edit) {
    return locked(() => {
      recover()
      const config = readJson(configPath), registry = readJson(appsPath)
      const draft = { config, apps: registry.apps }
      const result = edit(draft)
      if (result?.then) throw new Error('状态事务须为同步操作')
      let published
      try { published = readJson(routesPath) } catch (err) {
        if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err
      }
      commit(draft.config, draft.apps, registry.revision + 1, published)
      return result
    })
  }
  return { root, paths, config: () => readState(configPath), apps: () => readState(appsPath).apps,
    routes: () => readState(routesPath), update, key }
}
