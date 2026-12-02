import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync,
  readlinkSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util';
import { readPrivate, writePrivate, withFileLock } from './atomic-fs.mjs';
import { patchDocument, pinPluginLoadPaths } from './config-edit.mjs';

// ARM gateways may take tens of seconds just to initialize the OpenClaw CLI.
export const openClawTimeoutMs = 120_000;
export const configLockTimeoutMs = 3 * openClawTimeoutMs + 10_000;

function parseCommandJson(text, accept = () => true) {
  const candidates = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith('{')) continue;
    let depth = 0, quoted = false, escaped = false, end = i;
    for (; end < lines.length; end++) {
      for (const char of lines[end]) {
        if (quoted) {
          if (escaped) escaped = false;
          else if (char === '\\') escaped = true;
          else if (char === '"') quoted = false;
        } else if (char === '"') quoted = true;
        else if (char === '{') depth++;
        else if (char === '}') depth--;
      }
      if (depth <= 0) break;
    }
    if (depth !== 0) continue;
    try {
      const value = JSON.parse(lines.slice(i,end+1).join('\n'));
      if (value && typeof value === 'object' && accept(value)) candidates.push(value);
      i = end;
    } catch { /* Ignore banners containing braces. */ }
  }
  if (candidates.length !== 1) throw new Error('OpenClaw CLI 未返回明确的 JSON 结果');
  return candidates[0];
}

function runConfig(args, configPath) {
  const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' };
  if (configPath) env.OPENCLAW_CONFIG_PATH = configPath;
  const result = spawnSync('openclaw', ['config', ...args], {
    env, encoding: 'utf8', timeout: openClawTimeoutMs, maxBuffer: 4 * 1024 * 1024,
  });
  if (!result.error && args[0] === 'get' && result.status === 1 &&
      ['gateway','plugins','browser'].includes(args[1]) &&
      result.stderr.match(/Config path not found:\s*(\w+)/i)?.[1] === args[1]) return '{}';
  if (result.error || result.status !== 0) {
    // Validation errors can quote raw configuration values. Never forward these streams.
    throw new Error(`OpenClaw config ${args[0]} 失败。请在 Gateway 环境检查配置与插件权限。`);
  }
  return stripVTControlCharacters(result.stdout).trim();
}

export function discoverOpenClawConfig() {
  let result = process.env.OPENCLAW_CONFIG_PATH;
  if (!result) {
    const lines = runConfig(['file']).split(/\r?\n/).map(line => line.trim());
    const paths = [...new Set(lines.filter(line => line.startsWith('~/') || isAbsolute(line)))];
    const configs = paths.filter(path => /\.json5?$/i.test(path));
    if (configs.length === 1) result = configs[0];
    else if (paths.length === 1) result = paths[0];
    else throw new Error('OpenClaw config file 未返回唯一配置文件路径');
  }
  const file = result.startsWith('~/') ? join(homedir(), result.slice(2)) : result;
  if (!isAbsolute(file) || /[\x00-\x1f]/.test(file)) throw new Error('OpenClaw 配置路径无效');
  return file;
}

function readConfigFile(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o022) || stat.size > 8 * 1024 * 1024) {
      throw new Error('OpenClaw 配置须为当前用户拥有且仅属主可写的常规文件');
    }
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

function exclusiveWrite(file, data) {
  const fd = openSync(file, 'wx', 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

function rawDocument(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}

function needsResolution(doc) {
  return !doc || doc.$include !== undefined || /"\$include"\s*:/.test(JSON.stringify(doc.plugins));
}

function nativePlugins(configPath) {
  // Delegate JSON5 and $include parsing to the owning CLI. Read only the plugin subtree.
  return parseCommandJson(runConfig(['get', 'plugins', '--json'], configPath));
}

export function readOpenClawPlugins(configPath) {
  const doc = rawDocument(readConfigFile(configPath));
  if (!needsResolution(doc)) return doc.plugins ?? {};
  return nativePlugins(configPath);
}

// Read only the port numbers needed to keep the gateway and the legacy DSH
// login flow out of custom forwarding. The owning CLI resolves inherited JSON5.
export function readOpenClawServicePorts(configPath) {
  let doc;
  try { doc = rawDocument(readConfigFile(configPath)); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  const section = key => doc && doc.$include === undefined && !JSON.stringify(doc[key] ?? {}).includes('"$include"')
    ? doc[key] : parseCommandJson(runConfig(['get',key,'--json'], configPath));
  const gateway = section('gateway'), browser = section('browser');
  const plugins = needsResolution(doc) ? nativePlugins(configPath) : doc.plugins;
  const legacy = plugins?.entries?.['dsh-native-browser'];
  const cdp = [];
  for (const profile of [browser, ...Object.values(browser?.profiles ?? {})]) {
    if (profile?.cdpPort) cdp.push(profile.cdpPort);
    if (profile?.cdpUrl) cdp.push(Number(new URL(profile.cdpUrl).port));
  }
  return {gateway: gateway?.port, cdp, cdpStart: browser?.cdpPortRangeStart,
    legacy: legacy && legacy.enabled !== false ? legacy.config?.upstreamPort ?? 3080 : undefined};
}

function installedPluginPath(root, releaseDir) {
  const releases = join(root, 'console-releases');
  if (!/^[a-f0-9]{64}$/.test(basename(releaseDir)) || releaseDir !== join(releases,basename(releaseDir))) {
    throw new Error('控制台发行目录不属于当前 NAS_RELAY_ROOT');
  }
  const path = join(releaseDir, 'packages/plugin');
  for (const dir of [root, releases, releaseDir, dirname(path), path]) {
    const stat = lstatSync(dir, {throwIfNoEntry:false});
    if (!stat?.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o022)) {
      throw new Error('控制台发行目录缺失、权限不安全或含有软链接，请核对 NAS_RELAY_ROOT');
    }
  }
  const manifest = JSON.parse(readConfigFile(join(path,'openclaw.plugin.json')));
  const entry = lstatSync(join(path,'index.js'), {throwIfNoEntry:false});
  if (manifest.id !== 'nas-app-relay' || !entry?.isFile() || entry.uid !== process.getuid() || (entry.mode & 0o022)) {
    throw new Error('控制台发行目录中的 nas-app-relay 插件无效，请核对已安装版本');
  }
  return path;
}

function releaseLoadPaths(plugins, root, releaseDir) {
  const target = installedPluginPath(root, releaseDir);
  if (readlinkSync(join(root, 'current')) !== relative(root, releaseDir)) throw new Error('控制台 current 已发生变化，请重试安装');
  const paths = plugins.load?.paths ?? [];
  const entry = plugins.entries?.['nas-app-relay'];
  if (plugins.installs?.['nas-app-relay'] || (entry && entry.config?.relayRoot !== root)) {
    throw new Error('nas-app-relay 已有外部插件登记，请检查其来源与 relayRoot 后再安装');
  }
  const stable = join(root,'current/packages/plugin');
  const prefix = join(root,'console-releases') + '/';
  const owned = paths.filter(path => {
    if (path === target || path === stable) return true;
    if (typeof path !== 'string' || !path.startsWith(prefix) || !/^[a-f0-9]{64}\/packages\/plugin$/.test(path.slice(prefix.length))) return false;
    return installedPluginPath(root, dirname(dirname(path))) === path;
  });
  if (entry && !owned.length) throw new Error('现有 nas-app-relay 插件使用自定义加载位置，请核对登记后再安装');
  const next = [];
  for (const path of paths) {
    if (!owned.includes(path)) next.push(path);
    else if (!next.includes(target)) next.push(target);
  }
  if (!owned.length) next.push(target);
  return {owned, target, next};
}

function mergedPlugins(plugins, root, takeover, manageDaemon, registration) {
  const id = 'nas-app-relay';
  if (plugins.enabled === false || plugins.deny?.includes(id)) throw new Error('OpenClaw 已禁用插件或显式拒绝 nas-app-relay，请核对 Gateway 插件策略');
  const entry = plugins.entries?.[id] ?? {};
  const edit = {
    ...(registration ? {load: { ...plugins.load, paths: registration.next }} : {}),
    entries: { ...plugins.entries, [id]: {
      ...entry, enabled: true, config: {
        ...entry.config, relayRoot: root, ...(takeover ? { legacyDshMount: true } : {}),
        ...(manageDaemon === undefined ? {} : {manageDaemon}),
      },
    } },
  };
  // An empty allowlist is unrestricted in OpenClaw 2026.6.1.
  if (plugins.allow?.length && !plugins.allow.includes(id)) edit.allow = [...plugins.allow, id];
  if (takeover) {
    const legacy = plugins.entries?.['dsh-native-browser'];
    if (!legacy) throw new Error('原 DSH 插件登记不存在');
    edit.entries['dsh-native-browser'] = { ...legacy, enabled: false };
  }
  return { ...plugins, ...edit };
}

function mergePatch(before, after) {
  const patch = {};
  for (const [name, value] of Object.entries(after)) {
    if (isDeepStrictEqual(before?.[name], value)) continue;
    if (Array.isArray(value)) patch[name] = value.filter(item => !before?.[name]?.includes(item));
    else if (value && typeof value === 'object') patch[name] = mergePatch(before?.[name],value);
    else patch[name] = value;
  }
  return patch;
}

// The candidate is next to the live file so relative $includes resolve identically.
// No relayed request, log, or task response ever receives the file contents.
export function updateOpenClawPlugin(options) {
  return withFileLock(join(options.root, 'state/locks'), 'openclaw-config', () => writePluginUpdate(options), configLockTimeoutMs);
}

function writePluginUpdate({ root, configPath = discoverOpenClawConfig(), releaseDir, takeover = false, manageDaemon, onValidated, expectedDigest }) {
  if (process.env.OPENCLAW_NIX_MODE === '1') throw new Error('OpenClaw Nix 安装需从其 Nix 源配置插件');
  if (!isAbsolute(root) || !isAbsolute(configPath)) throw new Error('配置需要绝对路径');
  const raw = readConfigFile(configPath);
  if (expectedDigest && digest(raw) !== expectedDigest) throw new Error('OpenClaw 配置已变化，请重新探测后接管');
  const doc = rawDocument(raw);
  const direct = !needsResolution(doc);
  const plugins = direct ? (doc.plugins ?? {}) : nativePlugins(configPath);
  if (manageDaemon !== undefined && typeof manageDaemon !== 'boolean') throw new Error('manageDaemon 须为布尔值');
  // A standalone daemon can request takeover after the console was installed
  // with NAS_RELAY_NO_OPENCLAW_EDIT. Register that installed release too.
  if (!releaseDir && takeover) {
    const current = join(root,'current');
    if (lstatSync(current,{throwIfNoEntry:false})?.isSymbolicLink()) releaseDir = join(root,readlinkSync(current));
  }
  const registration = releaseDir ? releaseLoadPaths(plugins,root,releaseDir) : null;
  const next = mergedPlugins(plugins, root, takeover, manageDaemon, registration);
  const gatewayManaged = next.entries['nas-app-relay'].config.manageDaemon === true;
  if (isDeepStrictEqual(plugins, next)) return { changed: false, configPath, backupPath: null, gatewayManaged };

  let source = raw, before = plugins;
  if (registration?.owned.length && !isDeepStrictEqual(plugins.load.paths,registration.next)) {
    source = pinPluginLoadPaths(raw, registration.owned, registration.target);
    before = {...plugins, load:{...plugins.load, paths:registration.next}};
  }
  const candidateText = patchDocument(source,{plugins:mergePatch(before,next)});
  const nonce = randomUUID();
  const backupPath = join(root, 'state/backups', `openclaw.json.bak.${Date.now()}-${nonce}`);
  const parent = dirname(configPath);
  const candidate = join(parent, `.nas-relay-${nonce}.json`);
  exclusiveWrite(backupPath, raw);
  try {
    exclusiveWrite(candidate, candidateText);
    const verdict = parseCommandJson(runConfig(['validate', '--json'], candidate),
      value => value.path === candidate && typeof value.valid === 'boolean');
    if (verdict.valid !== true || verdict.path !== candidate) throw new Error('OpenClaw 配置未通过校验');
    if (readConfigFile(configPath) !== raw) throw new Error('OpenClaw 配置已被其他操作修改，请重试');
    onValidated?.({configPath, backupPath, before: digest(raw), after: digest(readConfigFile(candidate))});
    renameSync(candidate, configPath);
    const fd = openSync(parent, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    return { changed: true, configPath, backupPath, gatewayManaged };
  } finally {
    try { unlinkSync(candidate); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
}

function digest(value) { return createHash('sha256').update(value).digest('hex'); }
export const configDigest = path => digest(readConfigFile(path));

export function restorePluginBackup(root, receipt) {
  const { configPath, backupPath, before, after } = receipt;
  if (dirname(backupPath) !== join(root, 'state/backups')) throw new Error('无效的备份路径');
  return withFileLock(join(root, 'state/locks'), 'openclaw-config', () => {
    const live = configDigest(configPath);
    if (live === before) return;
    if (live !== after) throw new Error('OpenClaw 配置已有新的修改，请核对备份后恢复');
    const original = readPrivate(backupPath);
    if (digest(original) !== before) throw new Error('配置备份校验失败');
    writePrivate(configPath, original);
  });
}
