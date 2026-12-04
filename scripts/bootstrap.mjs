// Invoked by install.sh after checking the host runtime.
import {
  chmodSync, existsSync, readFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../packages/core/state-store.mjs';
import { privateDirectory } from '../packages/core/paths.mjs';
import { withFileLock, writePrivate } from '../packages/core/atomic-fs.mjs';
import { redactSecret } from '../packages/core/redact.mjs';
import { legacyDshSettings } from '../packages/core/adopter.mjs';
import { doctor } from '../packages/core/doctor.mjs';
import { configLockTimeoutMs, discoverOpenClawConfig, readOpenClawPlugins, updateOpenClawPlugin } from '../packages/core/openclaw-config.mjs';

import { currentRelease, replaceCurrent, stageConsoleRelease } from '../packages/core/console-release.mjs';
import { finishConsoleRelease, consoleUpdateBusy } from '../packages/core/console-transaction.mjs';

const source = fileURLToPath(new URL('../', import.meta.url));

function installRelease(store, configPath, manageDaemon) {
  const root = store.root;
  if (consoleUpdateBusy(store)) throw new Error('应用中心更新进行中，请稍后再试');
  const previous = currentRelease(root);
  const { target: next } = stageConsoleRelease(root, source);
  const dir = join(root,next);
  const bin = privateDirectory(join(root, 'bin'));
  let result;
  if (next !== previous) replaceCurrent(root, next);
  try {
    for (const [name, file] of Object.entries({'nas-relay':'cli/bin.mjs','nas-relayd':'daemon/main.mjs'})) {
      const path = join(bin, name);
      const wrapper = '#!/bin/sh\nset -eu\numask 077\n' +
        'NAS_RELAY_ROOT=$(CDPATH= cd -P "$(dirname "$0")/.." && pwd -P)\nexport NAS_RELAY_ROOT\n' +
        `exec node "$NAS_RELAY_ROOT/current/packages/${file}" "$@"\n`;
      if (previous && existsSync(path) && readFileSync(path, 'utf8') === wrapper) continue;
      writePrivate(path, wrapper);
      chmodSync(path, 0o700);
    }
    if (configPath) {
      result = updateOpenClawPlugin({root, configPath, releaseDir:dir, manageDaemon});
    }
  } catch (error) {
    if (next !== previous) replaceCurrent(root, previous);
    throw error;
  }
  if (next !== previous) finishConsoleRelease(store, next, previous);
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
