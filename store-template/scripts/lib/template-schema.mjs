import { assertArtifactUrl } from './store-urls.mjs'

const wrappers = new Set(['dsh-launcher', 'generic-process'])
const strategies = new Set(['npm', 'python-wheel', 'single-binary'])
const remoteIdsReserved = new Set(['custom', 'relay-system-config'])
const tokens = new Set(['BIND_HOST', 'PORT', 'HOME_DIR', 'WORKSPACE_DIR', 'MOUNT_PATH', 'APP_ID'])
const pathTokens = new Set(['MOUNT_PATH', 'APP_ID'])
const controls = /[\u0000-\u001f\u007f]/
const forbiddenEnv = /^(?:PATH|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_PATH|PYTHON.*|BASH_ENV|ENV|IFS|CDPATH|SHELLOPTS)$/i
const versionPattern = /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/
const object = value => !!value && typeof value === 'object' && !Array.isArray(value)
const validId = value => typeof value === 'string' && /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)
const listOf = (value, check, limit) => Array.isArray(value) && value.length > 0 &&
  value.length <= limit && value.every(check)
const string = (value, max) => typeof value === 'string' && value.length <= max && !controls.test(value)
const port = value => Number.isInteger(value) && value >= 1024 && value <= 65535
const machine = value => typeof value === 'string' && /^[a-z0-9_-]{1,24}$/.test(value)
const fields = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key))

export function validBinaryPath(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9._/-]{1,128}$/.test(value) && value !== '.relay-release.json' &&
    value.split('/').every(segment => segment && segment !== '.' && segment !== '..')
}

function validTemplateText(value, allowed = tokens) {
  return string(value, 256) && !/[{}]/.test(value.replace(/\{\{([A-Z_]+)\}\}/g, (match, token) =>
    allowed.has(token) ? '' : match))
}

export function renderTokens(value, substitutions) {
  return value.replace(/\{\{([A-Z_]+)\}\}/g, (match, token) => {
    if (!tokens.has(token) || !Object.hasOwn(substitutions, token)) throw new Error('未知的应用启动占位符')
    return substitutions[token]
  })
}

function localRequestPath(value) {
  return string(value, 2048) && /^\/(?!\/)[^\s\\%?#]*$/.test(value) && !value.includes('//') &&
    !value.split('/').some(segment => segment === '.' || segment === '..')
}

export function validateGenericRuntime(runtime) {
  if (!object(runtime) || runtime.wrapper !== 'generic-process' ||
      (runtime.bindHost !== undefined && runtime.bindHost !== '127.0.0.1') ||
      (runtime.defaultPort !== undefined && !port(runtime.defaultPort)) ||
      (runtime.requiresRestartOnOriginsChange !== undefined && runtime.requiresRestartOnOriginsChange !== false)) {
    throw new Error('通用应用只能绑定本机回环地址')
  }
  const { argsTemplate, envTemplate, readiness } = runtime
  if (!Array.isArray(argsTemplate) || argsTemplate.length > 64 || !argsTemplate.every(arg => validTemplateText(arg))) {
    throw new Error('应用启动参数过长或包含未知占位符')
  }
  if (envTemplate !== undefined && (!object(envTemplate) || Object.keys(envTemplate).length > 64 ||
      Object.entries(envTemplate).some(([key, value]) =>
        !/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(key) || forbiddenEnv.test(key) || !validTemplateText(value)))) {
    throw new Error('应用环境变量包含危险名称或未知占位符')
  }
  if (!fields(readiness, ['type', 'path', 'expectedStatuses', 'timeoutMs']) || readiness.type !== 'http' ||
      !validTemplateText(readiness.path, pathTokens) ||
      !localRequestPath(renderTokens(readiness.path, { MOUNT_PATH: '/openclaw/apps/probe', APP_ID: 'probe' })) ||
      !listOf(readiness.expectedStatuses, value => Number.isInteger(value) && value >= 100 && value <= 599, 32) ||
      !Number.isInteger(readiness.timeoutMs) || readiness.timeoutMs < 1000 || readiness.timeoutMs > 60000) {
    throw new Error('通用应用的就绪探针配置无效')
  }
  return runtime
}

const commonStrategy = ['type', 'arch', 'platform', 'binary', 'url', 'sha256']

function dshStrategy(strategy, version, url) {
  if (url.search) return false
  if (strategy.type === 'npm') {
    return fields(strategy, [...commonStrategy, 'package', 'minNodeVersion']) &&
      url.hostname === 'registry.npmjs.org' && url.pathname === '/@deepseek-ai/dsh/-/dsh-' + version + '.tgz' &&
      strategy.package === '@deepseek-ai/dsh@' + version && strategy.binary === 'node_modules/.bin/dsh' &&
      string(strategy.minNodeVersion, 64) && versionPattern.test(strategy.minNodeVersion)
  }
  const [, number, phase, iteration] = /^(\d+\.\d+\.\d+)(?:-(alpha|beta|rc)\.(\d+))?$/.exec(version) ?? []
  const wheel = phase ? number + { alpha: 'a', beta: 'b', rc: 'rc' }[phase] + iteration : number
  return !!wheel && fields(strategy, [...commonStrategy, 'package', 'minPythonVersion']) &&
    url.hostname === 'files.pythonhosted.org' &&
    url.pathname.split('/').pop() === `deepseek_harness_runtime_bin-${wheel}-py3-none-manylinux_2_28_aarch64.whl` &&
    strategy.package === 'deepseek-harness-runtime-bin==' + wheel && strategy.binary === 'bin/dsh' &&
    strategy.platform?.length === 1 && strategy.platform[0] === 'linux' &&
    strategy.arch?.length === 1 && strategy.arch[0] === 'arm64' &&
    string(strategy.minPythonVersion, 64) && versionPattern.test(strategy.minPythonVersion)
}

function validateStrategy(strategy, { version, generic, remote }) {
  if (!object(strategy) || !strategies.has(strategy.type) || !string(strategy.sha256, 64) || !/^[a-f0-9]{64}$/.test(strategy.sha256) ||
      (strategy.arch !== undefined && !listOf(strategy.arch, machine, 16)) ||
      (strategy.platform !== undefined && !listOf(strategy.platform, machine, 16))) {
    throw new Error('模板缺少可信制品或 SHA-256')
  }
  const url = assertArtifactUrl(strategy.url)
  if (strategy.type === 'single-binary') {
    if (!generic || !['raw', 'tar.gz'].includes(strategy.format) || !validBinaryPath(strategy.binary) ||
        (remote && !fields(strategy, [...commonStrategy, 'format']))) throw new Error('单文件制品配置无效')
  } else if (generic || (remote && !dshStrategy(strategy, version, url))) {
    throw new Error('应用启动方式与制品不匹配')
  }
}

function validateDisplay(data) {
  for (const name of [
    'summary', 'shortDesc', 'icon', 'category', 'categoryLabel', 'preferredStorage', 'defaultDataSubdir', 'firstUseHint',
  ]) {
    if (data[name] !== undefined && !string(data[name], 512)) throw new Error('应用商店展示字段无效')
  }
  if (data.highlights !== undefined && (!Array.isArray(data.highlights) || data.highlights.length > 16 ||
      !data.highlights.every(value => string(value, 512)))) throw new Error('应用商店亮点字段无效')
  if (data.screenshots !== undefined && (!Array.isArray(data.screenshots) || data.screenshots.length > 8 ||
      !data.screenshots.every(shot => fields(shot, ['title', 'preset', 'src']) && string(shot.title, 128) &&
        (shot.preset === undefined || string(shot.preset, 64)) && (shot.src === undefined || string(shot.src, 256))))) {
    throw new Error('应用商店截图字段无效')
  }
}

function validateRemoteTemplate(data, generic) {
  const { id, runtime, routing, storage, adoption } = data
  if (!fields(data, [
    'schemaVersion', 'id', 'name', 'defaultVersion', 'versions', 'supportedArch', 'storage', 'runtime', 'routing', 'adoption',
    'summary', 'shortDesc', 'icon', 'category', 'categoryLabel', 'preferredStorage', 'defaultDataSubdir',
    'firstUseHint', 'highlights', 'screenshots',
  ]) || remoteIdsReserved.has(id) || (id === 'dsh') === generic || !wrappers.has(runtime?.wrapper) ||
      runtime.adapter !== 'process' || runtime.bindHost !== '127.0.0.1' || !port(runtime.defaultPort) ||
      !fields(runtime, ['adapter', 'wrapper', 'bindHost', 'defaultPort', 'requiresRestartOnOriginsChange', 'readiness',
        ...(generic ? ['argsTemplate', 'envTemplate'] : [])]) ||
      (runtime.requiresRestartOnOriginsChange !== undefined && typeof runtime.requiresRestartOnOriginsChange !== 'boolean')) {
    throw new Error('远程模板含有不受支持的运行方式或字段')
  }
  if (!fields(routing, ['defaultSlug', 'authMode', 'stripPrefix', 'websocketPaths', 'legacyAlias', 'cookiePrefix',
      'requiresUserModelSetup']) || (routing.defaultSlug !== undefined && !validId(routing.defaultSlug)) ||
      !['dsh-token-exchange', 'relay-gateway-session'].includes(routing.authMode) ||
      (generic && routing.authMode !== 'relay-gateway-session') || typeof routing.stripPrefix !== 'boolean' ||
      !Array.isArray(routing.websocketPaths) || routing.websocketPaths.length > 32 ||
      !routing.websocketPaths.every(localRequestPath) ||
      (routing.cookiePrefix !== undefined && (routing.authMode !== 'dsh-token-exchange' || routing.cookiePrefix !== 'dsh-auth-')) ||
      (routing.legacyAlias !== undefined && (routing.authMode !== 'dsh-token-exchange' || routing.legacyAlias !== '/openclaw/dsh')) ||
      (routing.requiresUserModelSetup !== undefined && typeof routing.requiresUserModelSetup !== 'boolean')) {
    throw new Error('远程模板的入口或登录方式无效')
  }
  if (storage !== undefined && (!fields(storage, ['homeDir', 'defaultWorkspace', 'allowCustomNasMount', 'permissionsNote']) ||
      (storage.homeDir !== undefined && storage.homeDir !== 'home') ||
      (storage.defaultWorkspace !== undefined && storage.defaultWorkspace !== 'workspace') ||
      (storage.allowCustomNasMount !== undefined && typeof storage.allowCustomNasMount !== 'boolean') ||
      (storage.permissionsNote !== undefined && !string(storage.permissionsNote, 512)))) {
    throw new Error('远程模板的存储配置无效')
  }
  if (adoption !== undefined && (generic || !fields(adoption, [
    'detectLegacyPluginId', 'defaultProbePort', 'expectedProbeStatus',
  ]) || adoption.detectLegacyPluginId !== 'dsh-native-browser' || !port(adoption.defaultProbePort) ||
      adoption.expectedProbeStatus !== 401)) throw new Error('远程模板的接入配置无效')
  if (!generic && (!fields(runtime.readiness, ['type', 'path', 'expectedStatuses', 'tokenFile', 'timeoutMs']) ||
      runtime.readiness.type !== 'http' || runtime.readiness.path !== '/' || runtime.readiness.tokenFile !== 'run/dsh-launch.token' ||
      !listOf(runtime.readiness.expectedStatuses, status => status === 401, 1) ||
      !Number.isInteger(runtime.readiness.timeoutMs) || runtime.readiness.timeoutMs < 1000 ||
      runtime.readiness.timeoutMs > 60000)) throw new Error('远程 DSH 就绪探针配置无效')
  validateDisplay(data)
}

export function validateTemplate(data, { remote = false } = {}) {
  if (!object(data) || data.schemaVersion !== 1 || !validId(data.id) ||
      (remote && (!string(data.name, 128) || !data.name.trim())) ||
      (data.supportedArch !== undefined && !listOf(data.supportedArch, machine, 16)) ||
      !Array.isArray(data.versions) || !data.versions.length || data.versions.length > 100) {
    throw new Error('无效的应用模板')
  }
  const generic = data.runtime?.wrapper === 'generic-process'
  if (remote) validateRemoteTemplate(data, generic)
  if (generic) validateGenericRuntime(data.runtime)
  const versions = new Set()
  for (const release of data.versions) {
    if (!object(release) || !string(release.version, 64) || !versionPattern.test(release.version) ||
        versions.has(release.version) || (remote && !fields(release, ['version', 'strategies'])) ||
        !Array.isArray(release.strategies) || !release.strategies.length || release.strategies.length > 16) {
      throw new Error('模板版本无效或未声明制品')
    }
    versions.add(release.version)
    for (const strategy of release.strategies) validateStrategy(strategy, { version: release.version, generic, remote })
  }
  if (!versions.has(data.defaultVersion)) throw new Error('应用模板缺少默认版本制品')
  return data
}
