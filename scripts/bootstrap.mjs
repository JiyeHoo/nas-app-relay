// Invoked by install.sh after checking the host runtime.
import {
  chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync,
  renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../packages/core/state-store.mjs';
import { privateDirectory } from '../packages/core/paths.mjs';
import { syncDirectory, withFileLock, writePrivate } from '../packages/core/atomic-fs.mjs';
import { redactSecret } from '../packages/core/redact.mjs';
import { legacyDshSettings } from '../packages/core/adopter.mjs';
import { doctor } from '../packages/core/doctor.mjs';
import { configLockTimeoutMs, discoverOpenClawConfig, readOpenClawPlugins, updateOpenClawPlugin } from '../packages/core/openclaw-config.mjs';

const source = fileURLToPath(new URL('../', import.meta.url));

function stageRelease(releases) {
  const stage = mkdtempSync(join(releases, '.stage-'));
  const hash = createHash('sha256');
  function copy(path) {
    const from = join(source, path);
    const to = join(stage, path);
    const info = lstatSync(from);
    if (info.isDirectory()) {
      privateDirectory(to);
      for (const child of readdirSync(from).sort()) {
        if (!child.startsWith('.') && child !== 'node_modules') copy(join(path, child));
      }
    } else if (info.isFile()) {
      const data = readFileSync(from);
      hash.update(JSON.stringify([path, data.length]) + '\n').update(data);
      privateDirectory(dirname(to));
      writeFileSync(to, data, {flag:'wx', mode:info.mode & 0o111 ? 0o700 : 0o600});
    } else throw new Error(`安装源码中存在不支持的特殊文件 ${path}`);
  }
  try {
    for (const path of ['package.json', 'packages', 'scripts', 'templates', 'examples/dsh-relay']) {
      if (path !== 'templates' || existsSync(join(source, path))) copy(path);
    }
    const version = hash.digest('hex');
    const dir = join(releases, version);
    if (!existsSync(dir)) renameSync(stage, dir);
    return dir;
  } finally { rmSync(stage, {recursive:true, force:true}); }
}

function switchCurrent(root, target) {
  const next = join(root, '.current-' + randomUUID());
  symlinkSync(target, next);
  try { renameSync(next, join(root, 'current')); syncDirectory(root); }
  finally { rmSync(next, {force: true}); }
}

function installRelease(store, configPath, manageDaemon) {
  const root = store.root;
  const current = join(root, 'current');
  const existing = lstatSync(current, {throwIfNoEntry:false});
  const previous = existing?.isSymbolicLink() ? readlinkSync(current) : null;
  if (existing && !/^console-releases\/[a-f0-9]{64}$/.test(previous || '')) {
    throw new Error('current 已由其他部署使用，请选用独立 NAS_RELAY_ROOT');
  }
  const dir = stageRelease(privateDirectory(join(root, 'console-releases')));
  const next = relative(root, dir);
  const bin = privateDirectory(join(root, 'bin'));
  let result;
  if (next !== previous) switchCurrent(root, next);
  try {
    for (const [name, file] of Object.entries({'nas-relay':'cli/bin.mjs','nas-relayd':'daemon/main.mjs'})) {
      const path = join(bin, name);
      const wrapper = '#!/bin/sh\nset -eu\numask 077\n' +
        'NAS_RELAY_ROOT=$(CDPATH= cd -P "$(dirname "$0")/.." && pwd -P)\nexport NAS_RELAY_ROOT\n' +
        `exec node "$NAS_RELAY_ROOT/current/packages/${file}" "$@"\n`;
      if (existing && existsSync(path) && readFileSync(path, 'utf8') === wrapper) continue;
      writePrivate(path, wrapper);
      chmodSync(path, 0o700);
    }
    if (configPath) {
      result = updateOpenClawPlugin({root, configPath, releaseDir:dir, manageDaemon});
    }
  } catch (error) {
    if (next !== previous) {
      if (previous) switchCurrent(root, previous);
      else unlinkSync(current);
    }
    throw error;
  }
  // Once the gateway config is committed, its plugin and current must stay
  // on the same release even if persisting the daemon's config path fails.
  if (result) {
    if (result.backupPath) console.log('OpenClaw 配置备份', result.backupPath);
    if (store.config().openclaw.configPath !== configPath) store.update(({config}) => {config.openclaw.configPath = configPath;});
    return result.gatewayManaged;
  }
}

async function install() {
  if (process.argv.length > 2) throw new Error('使用 NAS_RELAY_ROOT、NAS_RELAY_SRC、NAS_RELAY_LAN_ORIGIN、NAS_RELAY_MANAGE_DAEMON 或 NAS_RELAY_NO_OPENCLAW_EDIT=1 配置部署');
  const mode = process.env.NAS_RELAY_MANAGE_DAEMON;
  if (mode !== undefined && mode !== '0' && mode !== '1') throw new Error('NAS_RELAY_MANAGE_DAEMON 需为 1（Gateway 托管）或 0（独立服务）');
  const manageDaemon = mode === undefined ? undefined : mode === '1';
  const skip = process.env.NAS_RELAY_NO_OPENCLAW_EDIT === '1';
  const configPath = skip ? null : discoverOpenClawConfig();
  let lanOrigin = process.env.NAS_RELAY_LAN_ORIGIN;
  if (!lanOrigin && configPath) {
    const legacy = legacyDshSettings(readOpenClawPlugins(configPath));
    const candidate = legacy.origins.find(item => {
      try { return !['127.0.0.1','localhost','[::1]'].includes(new URL(item.origin).hostname); }
      catch { return false; }
    });
    lanOrigin = candidate?.origin;
  }
  const store = createStore(process.env.NAS_RELAY_ROOT, { lanOrigin });
  const gatewayManaged = withFileLock(join(store.root,'state/locks'), 'install-console', () => installRelease(store, configPath, manageDaemon), configLockTimeoutMs + 10_000);
  const report = await doctor(store);
  console.log(JSON.stringify(report, null, 2));
  if (skip) console.log('已跳过 OpenClaw 配置。如需接入 Gateway，安装 OpenClaw 后重新执行安装脚本。');
  else console.log('请按现有服务管理方式重新加载 OpenClaw Gateway 以启用新版插件。');
  if (gatewayManaged) console.log('Gateway 重新加载插件后将启动并托管 nas-relayd。');
  else console.log('用现有服务管理器启动', join(store.root, 'bin/nas-relayd'));
  console.log('控制台', store.config().channels.lan.origin + '/openclaw/console/');
}

install().catch(error => { console.error(redactSecret(error.message)); process.exitCode = 1; });
