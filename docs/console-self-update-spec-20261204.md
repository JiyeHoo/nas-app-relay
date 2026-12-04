# NAS App Relay 应用商店本体更新（Self-Update）产品与技术方案

- **日期**：2026-12-04
- **适用仓库**：`JiyeHoo/nas-app-relay`（基线 `origin/master` `db7bb67` / `v3.2.1`）与 `JiyeHoo/nas-app-store`（基线 `main`）
- **交互原型**：[design-console-self-update-20261204.html](design-console-self-update-20261204.html)（单文件可直接在浏览器打开体验全部状态）
- **角色分工**：本方案完成产品拍板、交互设计与增量技术契约；研发据此实现代码、在本机 NE200/开发机安装验收并推送 GitHub。

---

## 1. 产品目标与核心拍板结论

普通应用已支持通过商店清单在线升级与回退，而应用中心控制台本体（含 Web UI、daemon、CLI 与 OpenClaw 插件）目前只能手工下载 Release 包执行 `scripts/install.sh` 并重载 Gateway。本期补齐**可控、可提醒、可安全切换、可自动回滚**的控制台本体更新闭环。

### 必须落地的 7 项拍板决定

| 决策项 | 拍板结论 | 核心理由 |
| --- | --- | --- |
| **1. 商店仓库复用方式** | **复用 `JiyeHoo/nas-app-store/main`，但绝不放进 `index.json` 的 `apps[]`**。新增源清单 `platform/nas-app-relay.json`，由 `scripts/build-index.mjs` 校验后同步投影到 `index.json` 顶层可选字段 **`platform.console`**；本体安装包 `tar.gz` 与 `SHA256SUMS` 继续挂在 `JiyeHoo/nas-app-relay` GitHub Releases。 | ① `store-registry.mjs` 旧版解析器只强检 `schemaVersion === 1` 与 `Array.isArray(apps)`，新增顶层 `platform` 对 `v3.0~v3.2.1` **100% 向后兼容**，旧控制台不会把本体误显示成可卸载普通应用；② 新版控制台一次 `refreshCatalog` 即可顺带拿到本体更新，直接复用 `ETag` 与 `githubMirrorPrefix` 加速下载，零新增限流面。 |
| **2. 默认更新策略** | **自动检查默认开启（12h 缓存 + 启动延迟检查 + 手动检查）；自动安装默认严格关闭（`autoInstall: false`）**。本期不提供无人值守后台自动切版。 | 控制台切换会短暂断开 Web 页面并重启托管中的普通应用（如正在运行的 DSH/录像），必须由用户在合适窗口显式确认后才执行。 |
| **3. 新版提醒与入口** | 检测到新版且未被「忽略此版本」时，在**顶栏「安装进度」旁显示轻量更新胶囊**、在**侧栏「存储与设置」显示角标与版本提示**；点击直接打开右侧「应用中心本体更新」抽屉，同时在「存储与设置」顶部提供常驻「应用中心版本与更新」卡片。禁止阻塞弹窗。 | 提醒明确、不可错过，但绝不打断用户日常打开应用、查路由或管存储。 |
| **4. 切换粒度区分** | 在制品元数据与索引中携带 `pluginHash`（`packages/plugin/**` 确定性 SHA-256），自动区分 **`daemon-only`（仅重启控制台）** 与 **`gateway-required`（含插件变更，需重载 OpenClaw Gateway）**，在更新确认前明示影响。 | 绝大多数 UI、商店、存储与 daemon 修复无需改动插件；区分后可避免每次小版本都要求用户去迅雷私有云暂停/恢复 OpenClaw。 |
| **5. Gateway / Daemon 安全切换与自动回滚** | 禁止 daemon 在 HTTP 处理器内自杀替换。采用 **「当前进程下载/校验/落盘 `console-releases/<hash>` → 事务日志 `self-update-tx.json` → 原子切 `current` 与验配 `openclaw.json` → 脱离进程（Detached Watchdog Helper）触发切换并做 30s 健康探针 → 失败自动回切 `current` 与 `openclaw.json` 备份」**。 | 保障切换过程不因旧 daemon 退出而中断，任何启动失败或端口异常都能在 30 秒内自动恢复旧版，不丢应用与配置。 |
| **6. 既有用户迁移** | `<= v3.2.1` 用户通过既有 `NAS_RELAY_ROOT=... sh scripts/install.sh` 完成一次性升级至首个支持本体更新的版本（如 `v3.3.0`），原有 `state/`、`apps/`、`secrets/` 与共享盘数据全量保留；新版本首次启动自动补写默认 `config.selfUpdate`，并自动纳管已有 `console-releases/<old-hash>` 作为首个回滚基线。 | 零破坏、零数据迁移成本；升级后立即拥有后续一键本体更新与回滚能力。 |
| **7. GitHub 两阶段发版链路** | 在 `nas-app-relay` 打 `vX.Y.Z` tag 触发 CI：先单测、确定性打包（内置 `release-meta.json`）、发 GitHub Release 并校验资产 HTTP 200 + SHA-256；**制品就绪后**再更新 `nas-app-store` 的 `platform/nas-app-relay.json` + `index.json`（默认提 PR，审核合入即推送）。 | 彻底杜绝商店索引先发、下载链接 404 的竞态。 |

---

## 2. 商店仓库扩展合同（`JiyeHoo/nas-app-store`）

### 2.1 新增清单文件：`platform/nas-app-relay.json`

```json
{
  "schemaVersion": 1,
  "id": "nas-app-relay",
  "name": "迅雷 NAS 应用中心",
  "repo": "JiyeHoo/nas-app-relay",
  "channels": {
    "stable": "3.3.0"
  },
  "releases": [
    {
      "version": "3.3.0",
      "tag": "v3.3.0",
      "channel": "stable",
      "releasedAt": "2026-12-05T08:00:00Z",
      "minNodeVersion": "24.9.0",
      "pluginHash": "7f3c9a...64hex",
      "breaking": false,
      "summary": "支持应用中心本体更新提醒、安全切版与失败自动回滚。",
      "highlights": [
        "顶栏与设置页新增本体更新提醒，默认关闭自动安装",
        "支持离线安装包更新与一键回滚到上一版本",
        "自动识别是否涉及 OpenClaw 插件变更，减少不必要的 Gateway 重载"
      ],
      "releaseNotesUrl": "https://github.com/JiyeHoo/nas-app-relay/releases/tag/v3.3.0",
      "artifact": {
        "format": "tar.gz",
        "filename": "nas-app-relay-console-v3.3.0.tar.gz",
        "url": "https://github.com/JiyeHoo/nas-app-relay/releases/download/v3.3.0/nas-app-relay-console-v3.3.0.tar.gz",
        "sha256": "b84b4d...64hex",
        "bytes": 286400
      }
    }
  ]
}
```

### 2.2 `index.json` 向后兼容投影与校验规则
- `scripts/build-index.mjs` 读取可选的 `platform/nas-app-relay.json`（缺失时允许跳过，兼容自定义模板商店），执行强校验：
  1. `version` 满足现有 `validStoreVersion` SemVer 规范，`channels.stable` 必须命中 `releases` 中某条记录；
  2. `artifact.url` 必须指向 `https://github.com/JiyeHoo/nas-app-relay/releases/download/v<version>/...`（或商店配置的官方仓库 releases 路径），严格走 `assertArtifactUrl`；
  3. `artifact.sha256` 与 `pluginHash` 必须为 64 位小写十六进制，`artifact.bytes` 在 `1 ~ 32 MiB` 范围内；
  4. `releases` 最多保留最近 5 条，确保 `index.json` 总体积继续远低于 2 MiB 上限。
- 校验通过后，写入 `index.json` 顶层字段 `platform: { console: { ... } }`，`schemaVersion` 保持 `1`，`apps[]` 与 `media` 结构零改动。

---

## 3. 产品交互与状态机设计

> 交互细节已在 [design-console-self-update-20261204.html](design-console-self-update-20261204.html) 中完整可点击演练（沿用 `packages/ui/styles/tokens.css` 的 V3 浅/深色视觉体系、左侧栏、顶栏、右侧抽屉与移动端底栏）。

### 3.1 入口布局
1. **顶栏更新胶囊（条件出现）**：位于「安装进度」按钮左侧。
   - 发现新版且未忽略：青绿高亮胶囊 `有新版 v3.3.0`；
   - 控制台已切换但插件待 Gateway 重载：琥珀胶囊 `待重载网关`；
   - 更新失败已自动回滚（用户未确认消除前）：琥珀警告胶囊 `已回滚 v3.2.1`；
   - 已是最新或用户选择了「忽略此版本」：顶栏隐藏胶囊，保持界面安静。
2. **侧栏版本锚点**：侧栏底部存储卡下方一行展示当前版本号（如 `应用中心 v3.2.1`），有新版时附加轻量圆点，点击直达设置页更新卡或弹出更新抽屉。
3. **「存储与设置」页 · 「应用中心版本与更新」卡片**（放在存储卡下方、网络/商店设置上方）：
   - 展示：当前版本 + 发行哈希前 8 位、OpenClaw 插件对齐状态（`已对齐` / `需重载 Gateway`）、托管模式（`Gateway 托管` / `独立守护进程`）、上次检查时间与当前下载通道（是否启用 GitHub 加速前缀）。
   - 控制项：
     - 「自动检查更新（仅提醒，不自动安装）」开关（**默认开**）；
     - 「自动安装更新」开关（**默认关，且本期锁定提示「为避免中断运行中的应用与会话，当前仅支持手动确认更新」**）；
     - 操作按钮：`立即检查更新`、`打开更新详情`（有新版时）、`离线包更新`、`回滚到上一版本（vX.Y.Z）`（存在上一可用版本时）。
4. **右侧「应用中心本体更新」抽屉**：承载版本变更对比、影响说明、前置检查、进度流转、断联重连提示、待重载指引、回滚确认与离线包路径提交。

### 3.2 状态机与异常体验

| 状态 | 界面呈现与用户可做操作 |
| --- | --- |
| `up_to_date` | 显示「当前已是最新版本 vX.Y.Z」、上次检查时间；提供「立即检查更新」「离线包更新」及「回滚到上一版本」（若有）。 |
| `checking` | 顶栏/按钮 loading 态，拉取 `index.json`（自动复用 ETag 与镜像加速前缀）。 |
| `update_available` | 显示 `v3.2.1 → v3.3.0`、变更亮点、包体积、明确提示「已关闭自动安装，需手动确认」以及重启影响标签（`仅重启控制台与托管应用` 或 `含插件更新，切换后需重载 OpenClaw Gateway`）。提供：**「立即更新」**、**「稍后提醒」**、**「忽略此版本」**。 |
| `blocked_busy` | 检测到 `TaskRunner` 存在正在运行的安装/升级/迁移任务时，禁用「立即更新」，说明阻塞任务并给「查看安装进度」直达按钮。 |
| `downloading` / `verifying` / `staging` | 阶段进度条实时更新（下载中 → 校验 SHA-256 → 预演发行目录与 OpenClaw 配置校验）。此阶段失败**零影响现网**，自动清理临时文件并允许重试。 |
| `switching` / `reconnecting` | 后端返回 `202` 后由脱离进程执行切换；前端切入「正在切换至 v3.3.0，控制台与托管应用将短暂重连…」视图，每 `1.5s` 轮询 `/api/v1/system/self-update/status`（遇到 `502/503/TypeError` 视为预期重启中，不弹报错），最长等待 `45s`；探测到新版本就绪后自动提示并刷新页面加载新版前端静态资源。 |
| `pending_gateway_reload` | 控制台与 daemon 已成功运行在新版，但检测到运行中的 OpenClaw Gateway 仍加载着旧插件哈希。显示琥珀引导条：**「控制台已更新至 v3.3.0；插件变更需重载 OpenClaw Gateway 后完全生效」**，内嵌 NE200 操作步骤（迅雷私有云 → OpenClaw → 配置调整 → 服务管理 → 暂停后恢复运行），Gateway 重载后自动消除。 |
| `rolled_back` | 新版 daemon 30 秒内健康探针失败或启动崩溃，看门狗已自动回滚 `current` 与 `openclaw.json` 备份并恢复旧版。前端重连后清晰展示「更新失败，已自动回滚至 v3.2.1，现有应用不受影响」、失败阶段与诊断日志摘要，提供「重试」或「离线包更新」。 |
| `check_failed` | GitHub/镜像不可达或响应校验失败，不阻塞现有商店使用，提示检查「应用商店与 GitHub 下载」中的加速前缀，并可直接切到「离线包更新」。 |

---

## 4. 技术架构设计（直接对接 `origin/master` 接缝）

### 4.1 持久化配置与状态文件

1. **扩展 `state/config.json`（`packages/core/state-store.mjs`）**：
   - 新增可选顶层 `selfUpdate` 字段（旧配置缺省时自动迁移补全，完全复用现有 `migrateStore` 事务模式）：
     ```json
     "selfUpdate": {
       "channel": "stable",
       "checkEnabled": true,
       "autoInstall": false,
       "checkIntervalHours": 12,
       "skippedVersion": ""
     }
     ```
   - `validateConfig()` 严格校验：`channel === 'stable'`、`typeof checkEnabled === 'boolean'`、`autoInstall === false`（本期服务端硬锁关闭，防止非法 PATCH 绕过）、`checkIntervalHours` 位于 `1 ~ 168`、`skippedVersion` 为空或合法 SemVer。
2. **新增本体更新状态目录与事务文件（`packages/core/paths.mjs`）**：
   - `state/self-update/`（`0700` 权限）：
     - `tx.json`：当前或最近一次切换/回滚的事务记录（`txId`, `action: 'upgrade'|'rollback'`, `status`, `fromVersion`, `toVersion`, `fromRelease`, `toRelease`, `pluginChanged`, `openclawReceipt`, `managedByGateway`, `startedAt`, `finishedAt`, `errorCode`, `errorMessage`）；
     - `history.json`：已安装版本历史链（记录 `currentRelease`、`previousRelease`、`releases[]` 及对应 `version`/`pluginHash`/`installedAt`）；
     - `downloads/`：受控下载缓存（仅存已校验的临时包，完成或失败后立即清理）。
   - 专属锁：`state/locks/self-update.lock`（与现有 `state` 锁、`openclaw-config` 锁严格按顺序获取，避免死锁）。

### 4.2 插件版本自报与版本对齐检测（`packages/plugin/`）

- 每个 `console-releases/<64-hex>/` 目录在落盘时包含 `release-meta.json`（记录 `version`、`releaseHash`、`pluginHash`；若为旧版安装缺失该文件，则实时计算 `packages/plugin` 树哈希或用目录名 `<64-hex>` 兜底）。
- `packages/plugin/index.js` 在启动时读取自身所在目录的 `releaseHash` 与 `pluginHash`，在向 daemon 转发 `/openclaw/console/*` 请求（或通过 `proxy.mjs` 的内部受信任桥接通道）时附带只读内部头：
  - `x-nas-relay-plugin-release: <64-hex>`
  - `x-nas-relay-plugin-hash: <64-hex>`
- daemon 仅在通过 `bridgeAuth` 验签后读取这两个头部并缓存在内存，从而实时准确判断：
  - `gatewayPluginAligned = (loadedPluginHash === currentPluginHash)`
  - 兼容旧插件：若请求未带该头且 `tx.json` 标记 `pluginChanged === true`，则视为待重载直到新插件上报新 `pluginHash`！

### 4.3 安全切换与脱离进程看门狗（核心时序）

```text
Web UI / CLI                   Old Daemon (3099)                 Detached Switch Helper         Managed Daemon / Gateway
     │                                 │                                    │                               │
     ├─ POST /self-update/apply ──────>│                                    │                               │
     │                                 ├─ 1. 拿锁 & 检无活跃任务             │                               │
     │                                 ├─ 2. 下载 tar.gz & 校验 SHA-256      │                               │
     │                                 ├─ 3. 解压预检 → console-releases/B   │                               │
     │                                 ├─ 4. 校验 minNode & 计算 pluginHash  │                               │
     │                                 ├─ 5. 写 tx.json (phase=staged)       │                               │
     │                                 ├─ 6. 原子切 current→B & 更新 bin/    │                               │
     │                                 ├─ 7. updateOpenClawPlugin(B)         │                               │
     │                                 │     (失败则立刻切回 current→A 返回)  │                               │
     │                                 ├─ 8. spawn detached helper ─────────>│                               │
     │<─ 202 { txId, switching } ──────┤                                    │                               │
     │                                 │                                    ├─ 9. 通知优雅退出 / SIGTERM ───>│
     │   (每 1.5s 轮询状态，            │<── SIGTERM / IPC restart ──────────┤                               │
     │    忽略瞬断 502/503)            ├─ 关闭 HTTP/子进程并 exit(0)         │                               ├─ 自动拉起 current(B)
     │                                 X                                    │                               │   new daemon 启动
     │                                                                      ├─ 10. 30s 内轮询新 daemon 健康  │
     │                                                                      │   ├─ [成功] tx=succeeded       │
     │                                                                      │   │   清理 >3 个旧 release       │
     │                                                                      │   └─ [失败/超时] 自动回滚：    │
     │                                                                      │       杀新进程 → current→A      │
     │                                                                      │       restorePluginBackup()     │
     │                                                                      │       拉起旧 daemon & 写 rolled_back
     │<── 200 { status: succeeded / pending_gateway_reload / rolled_back } ─┴───────────────────────────────┘
```

#### 关键工程细节（避免踩坑）
1. **旧插件与新插件的双重兼容重启**：
   - 在新版 `packages/plugin/managed-daemon.mjs` 中监听新 IPC 消息 `{ type: 'relay-self-update-restart' }`：收到后不增加 `failures` 计数、不等待退避，在旧子进程 `close` 后 **100ms 内**立刻按 `join(root, 'current/packages/daemon/main.mjs')` 拉起新 daemon。
   - **当 Gateway 仍跑着旧版插件时**：旧 daemon 收到切换信号后直接 `stop()` 并 `process.exit(0)`，现有 `managed-daemon.mjs` 的 `child.once('close')` 会在 `backoffMs[0] = 1000ms` 后自动拉起新的 `current/packages/daemon/main.mjs`（实测安全可行，零依赖新插件即可完成首跳重启！）。
2. **独立托管模式（`NAS_RELAY_GATEWAY_MANAGED !== '1'`）**：
   - 看门狗在旧 daemon 退出释放端口后等待 `3s`，若端口已有新进程监听（systemd/supervisord 自动拉起）则直接进入健康探针；若仍未监听，则看门狗以 `detached: true` 启动 `$NAS_RELAY_ROOT/bin/nas-relayd`，避免独立托管用户更新后失联。
3. **不删除运行中的插件目录（GC 红线）**：
   - 清理旧 `console-releases/<hash>` 时，保留集合 = `{ currentRelease, previousRelease, lastLoadedGatewayPluginRelease }` + 最近 3 个成功版本，严禁删除 OpenClaw Gateway 尚未重载前仍在加载的旧插件目录。
4. **安全解压与制品核验**：
   - 新增 `packages/core/console-archive.mjs`：拒绝绝对路径、`..` 路径穿越、符号链接/硬链接、非白名单顶层目录、超过 `32 MiB` 或超过 `2000` 文件的归档；解压后复算文件树哈希并写入 `console-releases/<64-hex>`，与 `bootstrap.mjs` 目录结构完全一致，确保 `scripts/install.sh` 与在线自更新产出的目录 100% 互通。
5. **不并发、防重入**：
   - 有普通应用任务（install/upgrade/migrate/uninstall）运行时，拒绝发起本体更新（`409 TASK_IN_PROGRESS`）；反之，当 `self-update` 处于 `downloading ~ switching` 时，`TaskRunner` 也拒绝新提交普通应用任务（`409 SELF_UPDATE_IN_PROGRESS`）。

### 4.4 API 与 CLI 增量契约

| 接口 / CLI | 作用 |
| --- | --- |
| `GET /api/v1/system/self-update` | 返回当前版本、发行哈希、Gateway 插件对齐态、可用新版信息、默认策略、当前/最近事务状态及可回滚版本列表。 |
| `POST /api/v1/system/self-update/check` | 手动立即检查更新（复用 `refreshCatalog` + 商店缓存校验，返回最新更新态）。 |
| `PATCH /api/v1/system/self-update/config` | 修改 `checkEnabled`、`skippedVersion`（`autoInstall` 本期强制拒收 `true`，返回 `400 AUTO_INSTALL_DISABLED`）。 |
| `POST /api/v1/system/self-update/apply` | 触发在线更新（参数：`{ version, confirmRestart: true }`）或离线包更新（`{ sourcePath, sha256, confirmRestart: true }`）；预检通过后返回 `202 { txId, phase: 'switching', pluginChanged }`。 |
| `POST /api/v1/system/self-update/rollback` | 一键回滚到 `previousRelease`（参数：`{ targetRelease, confirmRestart: true }`），复用同一看门狗切换与恢复链路。 |
| `GET /api/v1/system/self-update/status` | 轻量健康与事务轮询端点（返回当前运行进程真实 `version`、`releaseHash`、`pluginAligned` 与 `tx` 状态），供前端断联重连轮询使用。 |
| `nas-relay self-update check \| apply \| rollback \| status` | 配套 CLI 子命令，方便运维在容器终端排查或脱离浏览器执行回滚。 |

---

## 5. GitHub 发版链路规范

1. **新增打包脚本 `scripts/build-release.mjs`（在 `nas-app-relay` 仓库）**：
   - 输入版本号（校验与 `package.json` 一致）；
   - 仅打包白名单文件，计算 `packages/plugin/**` 的 `pluginHash` 写入包内 `release-meta.json`；
   - 输出 `dist/nas-app-relay-console-vX.Y.Z.tar.gz`、`dist/SHA256SUMS` 与 `dist/release-entry.json`（可直接合入 `nas-app-store`）。
2. **新增发版 Workflow `.github/workflows/release-console.yml`（在 `nas-app-relay` 仓库）**：
   - 触发：`push` tag `v*.*.*`；
   - 步骤：`npm test` → `node scripts/build-release.mjs` → 临时目录冷启动自检（校验 `package.json`、`packages/plugin/openclaw.plugin.json`、`daemon/main.mjs` 语法）→ 发布 GitHub Release 并上传 `tar.gz` + `SHA256SUMS` → 校验上传后资产下载链接返回 `200` 且 SHA-256 匹配。
3. **同步 `JiyeHoo/nas-app-store`（阶段 B，人工把关合入）**：
   - Workflow（或本地 `scripts/publish-store-release.mjs`）读取已验证的 `release-entry.json`，更新 `JiyeHoo/nas-app-store` 的 `platform/nas-app-relay.json`，运行 `node scripts/build-index.mjs` 刷新 `index.json` 并提交 PR 到 `main`；
   - `nas-app-store` 既有 `Validate store index` CI 自动校验 `platform/nas-app-relay.json` 与 `index.json` 一致性，审核合入 `main` 后全网设备即检测到新版提醒。

---

## 6. 既有用户迁移路径

1. **老版本（`v3.0.0 ~ v3.2.1`）→ 首个本体更新版本（如 `v3.3.0`）**：
   - 用户沿用既有部署方式下载 `v3.3.0` Release 包并在原 `NAS_RELAY_ROOT` 执行 `sh scripts/install.sh`，随后重载一次 OpenClaw Gateway。
   - **升级脚本增强**：`scripts/bootstrap.mjs` 在落盘新发行版时同步写入 `release-meta.json` 与更新 `state/self-update/history.json`（自动把原 `current` 指向的 `v3.2.1` 目录登记为 `previousRelease`）。
2. **数据与配置平滑升级**：
   - `state/config.json`、`state/apps.json`、`state/routes.json`、`state/secrets/*.key`、`apps/` 及共享盘应用数据**零改动、零丢失**；
   - `state-store.mjs` 启动时自动为缺少 `selfUpdate` 字段的旧配置注入 `{ channel: 'stable', checkEnabled: true, autoInstall: false, checkIntervalHours: 12, skippedVersion: '' }`。
3. **自 `v3.3.0` 起**：后续所有小版本/大版本更新均在控制台内收到提醒、点选确认一键完成，不再需要手工进容器解压执行 `install.sh`。

---

## 7. 研发验收清单

### 7.1 仓库与兼容性验收
- [ ] `JiyeHoo/nas-app-store` 更新 `platform/nas-app-relay.json` 并运行 `node scripts/build-index.mjs` 生成含 `platform.console` 的 `index.json`，CI 校验通过；
- [ ] 用未升级的 `v3.2.1` 控制台刷新新版 `index.json`：正常加载所有普通应用，不报错，且商店列表不出现控制台本体。

### 7.2 核心安全与默认策略验收
- [ ] 默认配置验证：`checkEnabled === true`、`autoInstall === false`；调用 `PATCH /api/v1/system/self-update/config` 传 `autoInstall: true` 被服务端 `400` 拒绝；
- [ ] 篡改 `tar.gz` 任意 1 字节或构造路径穿越/软链归档：在 `verifying/staging` 阶段直接失败并清理临时文件，`current` 与 `openclaw.json` 零改动；
- [ ] 存在运行中的普通应用安装/迁移任务时，本体更新接口返回 `409` 并提示查看安装进度。

### 7.3 本机实装、安全切换与自动回滚演练
- [ ] **既有用户迁移验证**：在模拟/实机 `v3.2.1` 环境（含已安装应用与配置）通过 `scripts/install.sh` 升级至新版本，所有应用、路由、密钥与数据目录完好，设置页正确识别旧版为可回滚版本；
- [ ] **`daemon-only` 热切换验证**：发布一个仅改 UI/daemon（`pluginHash` 不变）的测试版本，在控制台点「立即更新」，前端自动重连并展示新版本号，无需重载 OpenClaw Gateway，托管应用自动恢复运行；
- [ ] **`gateway-required` 提示验证**：发布一个改动 `packages/plugin/` 的测试版本，更新完成后界面明确显示「待重载 OpenClaw Gateway」与 NE200 操作指引；重载 Gateway 后自动转为「已对齐」；
- [ ] **故障注入自动回滚验证**：注入新版本启动即崩溃（退出码 1），看门狗在 30 秒内自动将 `current` 与 `openclaw.json` 回滚至上一版并恢复旧 daemon，前端重连后展示 `rolled_back` 报告且原应用可用；
- [ ] **手动一键回滚验证**：更新成功后点击「回滚到上一版本」，可安全切回旧版并正常工作；
- [ ] **离线包与加速前缀验证**：断网模拟 GitHub 超时提示清晰，使用本地 `tar.gz` + `SHA256SUMS` 离线更新成功；配置 `githubMirrorPrefix` 时下载日志确认优先走加速前缀。

### 7.4 UI 交互验收（桌面 + 390px 手机）
- [ ] 浅色/深色主题下，顶栏更新胶囊、侧栏版本提示、设置页「应用中心版本与更新」卡片及右侧抽屉均无重叠、截断或横向溢出；
- [ ] 点击「忽略此版本」后顶栏胶囊消失，但设置页仍可随时找回并手动升级；若发布更高版本则自动重新提醒。
