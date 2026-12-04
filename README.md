<div align="center">

<picture>
  <img src="docs/assets/hero-banner.svg" width="100%" alt="NAS App Relay 社区第三方开源 NAS 应用管理控制台">
</picture>

<br>

[![Release v3.0.0](https://img.shields.io/badge/release-v3.0.0-0d9488?style=flat-square)](https://github.com/JiyeHoo/nas-app-relay/releases/latest)
[![NE200 ARM64](https://img.shields.io/badge/tested%20on-NE200%20ARM64-0284c7?style=flat-square)](#verification)
[![Tests 107 Passing](https://img.shields.io/badge/tests-107%20passing-10b981?style=flat-square)](test)
[![License MIT](https://img.shields.io/badge/license-MIT-475569?style=flat-square)](LICENSE)

<p>
  <strong>社区第三方开源的 NAS 应用管理控制台</strong>，适配迅雷私有云 NE200 与 OpenClaw 网关。<br>
  在电脑与手机上统一管理应用安装、访问转发、设备性能监控，以及机械硬盘与系统盘双盘分层存储。
</p>

<p>
  <a href="#features">核心特性</a>　·　
  <a href="#architecture">工作原理</a>　·　
  <a href="#gallery">真机截图</a>　·　
  <a href="#install">快速安装</a>　·　
  <a href="#app-store">应用商店与上架</a>　·　
  <a href="#cli">CLI 速查</a>　·　
  <a href="docs/console-deploy.md">部署手册</a>
</p>

</div>

---

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/console/dashboard-dark.png">
    <img src="docs/assets/console/dashboard-light.png" width="100%" alt="NAS 应用中心宽屏首页，自动适配 GitHub 浅色与深色主题">
  </picture>
  <br>
  <sub><b>NE200 真机实拍</b> · 自动适配 GitHub 浅色 / 深色主题 · 实时呈现 CPU、内存、负载与双盘余量</sub>
</p>

<a id="features"></a>
## 核心特性

<table>
  <tr>
    <td width="33.3%" valign="top">
      <h4>应用商店与自建接入</h4>
      <p>一键安装 <b>DeepSeek Harness (DSH)</b>，支持联网下载与 <b>SHA-256 离线包导入</b>；内置 3 步向导，零代码接入任意本地网页服务，老设备亦可零中断关联已有 DSH。</p>
    </td>
    <td width="33.3%" valign="top">
      <h4>动态光流网关（零重启）</h4>
      <p>统一 OpenClaw 插件热加载 <code>routes.json</code>，日常开关电脑/手机渠道或增删应用<b>无需重启 Gateway</b>；可视化访问流向与通路诊断清晰直观。</p>
    </td>
    <td width="33.3%" valign="top">
      <h4>机械硬盘 / eMMC 双盘分层</h4>
      <p>自动识别机械硬盘共享卷与系统盘，将工作区、文档、图片、音乐与离线缓存写入数据盘 <code>NAS应用数据</code>（文件管理直接可见），仅将密钥与配置留在系统盘保护区，支持无损迁移。</p>
    </td>
  </tr>
  <tr>
    <td width="33.3%" valign="top">
      <h4>实时硬件与单应用监控</h4>
      <p>首页实时展示 ARM64 处理器占用与波形、芯片温度、内存、GPU/系统负载及双盘余量；每个托管应用独立呈现 CPU 与内存占用。</p>
    </td>
    <td width="33.3%" valign="top">
      <h4>平滑升级与一键回退</h4>
      <p>不可变版本目录配合原子软链切换；升级异常自动回切旧版，保留历史版本随时一键回到旧版；卸载应用<b>默认保留会话与机械硬盘数据</b>。</p>
    </td>
    <td width="33.3%" valign="top">
      <h4>零外部依赖与安全隔离</h4>
      <p>纯 Node.js ESM 与离线前端，无外网 CDN 依赖；绝不保存 OpenClaw Gateway Token，严格限制 <code>127.0.0.1</code> 上游防 SSRF、Cookie 路径隔离与 <code>0600</code> 日志脱敏。</p>
    </td>
  </tr>
</table>

---

<a id="architecture"></a>
## 工作原理与双盘存储

电脑和手机分别通过局域网与 **迅雷NAS APP** 进入 OpenClaw 安全门禁，统一打开 NAS 应用；程序与安全配置留在系统盘，文档、图片、音乐与离线安装包自动存入机械硬盘：

<p align="center">
  <a href="docs/assets/architecture.svg">
    <img src="docs/assets/architecture.svg" width="100%" alt="NAS App Relay 工作原理与双盘存储简图">
  </a>
</p>

<details>
<summary><b>开发者向：查看核心模块组成与鉴权热更新时序</b></summary>

<br>

| 核心模块 | 目录 | 职责说明 |
| --- | --- | --- |
| **统一动态网关插件** | [`packages/plugin`](packages/plugin) | 启动时注册固定前缀，热加载 `routes.json`，统一处理 OpenClaw 原生鉴权、Cookie 隔离、HTTP 与 WebSocket 转发 |
| **控制面守护进程** | [`packages/daemon`](packages/daemon) | 监听 `127.0.0.1:3099`，提供 REST/SSE API 与静态前端托管，支持由 OpenClaw 插件自动托管启停 |
| **核心引擎** | [`packages/core`](packages/core) | 进程托管与退避自愈、双盘存储发现与迁移、硬件/进程遥测、模板安装升级回退、5 步入口诊断 |
| **离线响应式界面** | [`packages/ui`](packages/ui) | 零构建、零外网 CDN，内置浅/深色双主题、离线 SVG 二维码、动态光流画布与内置「使用指南」 |
| **命令行工具与模板** | [`packages/cli`](packages/cli) · [`templates`](templates) | 提供与 Web 控制台一致的运维命令（`nas-relay`）及声明式应用安装清单（`manifest.json`） |

```mermaid
sequenceDiagram
    autonumber
    participant Client as 电脑 / Android 浏览器
    participant GW as OpenClaw Gateway (nas-app-relay)
    participant Daemon as nas-relayd (127.0.0.1:3099)
    participant App as 托管应用 (127.0.0.1:3089)

    Note over Client,App: 1. 登录换取路径隔离会话 Cookie（插件与控制面不存储 Gateway Token）
    Client->>GW: POST /openclaw/relay-auth/console-login (Bearer Gateway Token)
    GW-->>GW: OpenClaw 原生 auth:"gateway" 校验通过
    GW-->>Client: 204 Set-Cookie (HttpOnly#59; SameSite=Strict#59; Path=/openclaw/console/)

    Note over Client,App: 2. 动态开关渠道或安装应用（零重启 Gateway）
    Client->>GW: PATCH /openclaw/console/api/v1/routes/dsh
    GW->>Daemon: 验签 Cookie + 内部桥接密钥转发
    Daemon->>Daemon: 原子写入 state/routes.json (revision++)
    Daemon-->>Client: 200 OK（前端实时更新访问流向）

    Note over Client,App: 3. 业务访问与 WebSocket 实时连接
    Client->>GW: GET / Upgrade /openclaw/apps/dsh/*
    GW-->>GW: 毫秒级热加载 routes.json 校验 Host / Origin / Cookie
    GW->>App: 转发至 127.0.0.1:3089 (HTTP / WS 101)
    App-->>Client: 原生页面、终端与流式回复
```

</details>

---

<a id="gallery"></a>
## 真机界面画廊

以下画面全部实拍于 **迅雷私有云 NE200 (ARM64)**，覆盖桌面宽屏与 Android 手机浏览器（384px / 390px / 1280px）及浅色/深色主题：

### 桌面宽屏视图

<table>
  <tr>
    <td width="50%" align="center">
      <a href="docs/assets/console/desktop-store.png"><img src="docs/assets/console/desktop-store.png" width="100%" alt="应用商店"></a><br>
      <sub><b>应用商店</b> · 分类卡片、详情截图、自建网页接入与离线包导入</sub>
    </td>
    <td width="50%" align="center">
      <a href="docs/assets/console/desktop-routes.png"><img src="docs/assets/console/desktop-routes.png" width="100%" alt="访问与转发流向图"></a><br>
      <sub><b>访问与转发</b> · 动态光流拓扑、独立渠道开关与一键通路检测</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="docs/assets/console/desktop-settings.png"><img src="docs/assets/console/desktop-settings.png" width="100%" alt="存储与设置页面"></a><br>
      <sub><b>存储与设置</b> · 机械硬盘 / 系统盘容量对比、数据目录与外观设置</sub>
    </td>
    <td width="50%" align="center">
      <a href="docs/assets/console/dashboard-dark.png"><img src="docs/assets/console/dashboard-dark.png" width="100%" alt="深色模式首页"></a><br>
      <sub><b>深邃暗色主题</b> · 实时性能仪表盘与极简应用卡片</sub>
    </td>
  </tr>
</table>

<details>
<summary><b>展开查看 Android 手机端真机实拍（首页 / 商店 / 访问流向 / 数据盘迁移）</b></summary>

<br>

<table>
  <tr>
    <td width="25%" align="center">
      <a href="docs/assets/console/mobile-home.png"><img src="docs/assets/console/mobile-home.png" width="100%" alt="手机首页"></a><br>
      <sub>手机首页</sub>
    </td>
    <td width="25%" align="center">
      <a href="docs/assets/console/mobile-store.png"><img src="docs/assets/console/mobile-store.png" width="100%" alt="手机应用商店"></a><br>
      <sub>应用商店</sub>
    </td>
    <td width="25%" align="center">
      <a href="docs/assets/console/mobile-routes.png"><img src="docs/assets/console/mobile-routes.png" width="100%" alt="手机访问流向"></a><br>
      <sub>访问流向</sub>
    </td>
    <td width="25%" align="center">
      <a href="docs/assets/console/mobile-storage-migration.png"><img src="docs/assets/console/mobile-storage-migration.png" width="100%" alt="手机数据盘迁移"></a><br>
      <sub>数据盘无损迁移</sub>
    </td>
  </tr>
</table>

</details>

---

<a id="install"></a>
## 快速安装到 NE200

> [!NOTE]
> **安装前提**：先确认 Android **迅雷NAS APP** 已能正常打开这台 NAS 的 OpenClaw；以下操作在 **OpenClaw Gateway 所在的 Linux 容器环境**中以同一系统用户执行，需要 `OpenClaw CLI`、`Node.js >= 24.9.0` 与一个可持久化的私有目录。

### 1. 获取 v3.3.0 发行包或源码

从默认分支 `master` 获取包含应用商店的控制台。NAS 无法连 GitHub 时，可以在电脑上克隆后，将源码传入 NAS。

```sh
git clone --branch master --depth 1 https://github.com/JiyeHoo/nas-app-relay.git
cd nas-app-relay
```

也可以从 GitHub Releases 下载 `nas-app-relay-console-v3.3.0.tar.gz` 和 `SHA256SUMS`，校验后解压安装。旧版用户沿用原私有目录执行一次安装并重载 Gateway，此后可从「存储与设置 → 应用中心版本与更新」接收新版提醒，手动决定何时安装。 [v3.3.0 发布包](https://github.com/JiyeHoo/nas-app-relay/releases/tag/v3.3.0)

### 2. 一键安装并交由 Gateway 自动托管

将 `NAS_RELAY_LAN_ORIGIN` 替换为电脑浏览器平时打开 OpenClaw 的真实地址（含协议与端口）：

```sh
export NAS_RELAY_ROOT="$HOME/.openclaw/nas-relay-console"
export NAS_RELAY_LAN_ORIGIN="http://192.168.1.20:8080"
NAS_RELAY_MANAGE_DAEMON=1 sh scripts/install.sh
```

脚本会自动创建 `0700` 私有目录、在 `state/backups/` 备份 `openclaw.json`、注册统一插件并通过 `openclaw config validate --json` 校验后才生效。

### 3. 重新加载 OpenClaw 并登录使用

在迅雷NAS APP 的「OpenClaw → 服务管理」暂停并恢复一次 OpenClaw，即可通过电脑或 Android 手机访问（使用你的 **OpenClaw Gateway Token** 登录）：

| 访问方式 | 打开地址 | 说明 |
| --- | --- | --- |
| **家里电脑（局域网）** | `http://192.168.1.20:8080/openclaw/console/` | 将主机和端口换成你实际的 OpenClaw 局域网地址 |
| **Android 手机（远程）** | `http://127.0.0.1:5050/openclaw/console/` | 先在 **迅雷NAS APP** 打开 OpenClaw 保持连接，再用**同一部手机**的浏览器访问 |

> [!TIP]
> 手机上的 `127.0.0.1:5050` 是 **迅雷NAS APP** 在**手机本机**建立的加密转发入口；登录后建议先去 **「存储与设置」** 选定机械硬盘共享文件夹，再前往 **「应用商店」** 安装第一个应用。

---

<a id="app-store"></a>
## GitHub 应用商店与上架

商店目录已在 GitHub 公开，收录 DeepSeek Harness、FileBrowser 等应用。清单记录应用版本和制品指纹，单二进制安装包由各应用的 GitHub Release 分发。 [商店仓库](https://github.com/JiyeHoo/nas-app-store) · [公开索引](https://raw.githubusercontent.com/JiyeHoo/nas-app-store/main/index.json)

使用当前版本的控制台，在「应用商店」点击「刷新商店」即可获取新应用和版本。在线安装和更新时，进度页会显示下载速度，开始切换应用前可以取消。 [安装说明](#install)

从 v3.2 开始，已托管的应用有兼容的新版本时，商店卡片会显示「有更新」。点「更新」核对版本，确认后由控制台校验制品、重启应用并沿用原有数据目录和访问地址。 [更新与回退说明](docs/app-store.md#在商店更新已安装的应用)

发布应用时，先上传 Linux ARM64 或 x64 制品到应用的公开 GitHub Release，再向商店提交清单和图标。也可以附带截图，展示在应用详情中。合并到 `main` 后，GitHub Actions 会校验素材并自动更新索引。 [使用与上架指南](docs/app-store.md)

---

<a id="cli"></a>
## CLI 命令速查

Web 控制台与 `nas-relay` 命令行工具共用同一核心引擎与状态目录，支持通过终端自动化部署与排障：

```sh
# 环境体检与状态查看
nas-relay doctor                                            # 检查架构、Node/Python、双盘空间与插件状态
nas-relay list                                              # 列出全部已安装与关联的应用

# 模板安装、存量接入与生命周期管理
nas-relay templates list                                    # 查看模板（v3.1 同时显示商店缓存）
nas-relay templates refresh                                 # 从 GitHub 同步商店目录（v3.1）
nas-relay install dsh --app-id dsh-work --lan --no-mobile   # 一键安装独立 DSH（支持 --strategy python-wheel）
nas-relay install filebrowser --app-id files --lan          # 安装已同步的 FileBrowser（v3.1）
nas-relay adopt dsh --detect                                # 自动探测并关联已有 DSH（支持 --readonly / --takeover）
nas-relay start|stop|restart <app-id>                       # 托管应用启停与重启
nas-relay upgrade <app-id> --version <ver>                  # 平滑升级（异常自动回切旧版）
nas-relay rollback <app-id>                                 # 一键回退至保留的上一版本
nas-relay uninstall <app-id>                                # 卸载应用（默认保留数据）

# 转发热更新与通路诊断
nas-relay route check <app-id>                              # 5 步入口与安全门槛诊断
nas-relay route enable <app-id> --channel mobile --restart  # 开启手机入口并按需平滑同步信任主机
```

---

<a id="verification"></a>
## 设备真机验证

| 验证维度 | 实测结果 |
| --- | --- |
| **目标硬件与运行时** | 迅雷私有云 **NE200** · Linux ARM64 · OpenClaw `2026.6.1` · Node.js `24.16.0` · Python `3.11.2` |
| **自动化回归测试** | NE200 容器内串行执行全部 **107 项测试 100% 通过**（安全校验、热加载、WS 转发、双盘存储、遥测、离线导入与升级回退） |
| **双盘存储与离线安装** | 在真实共享机械硬盘导入约 `99 MB` 官方 ARM64 wheel 离线包、无 pip 环境安装独立 DSH、迁移工作区并切回后文件校验完全一致 |
| **Android 迅雷NAS APP 中继** | 客户端 `1.1.34` 跨网中继打开控制台与 DSH，WebSocket 握手 `101`、终端与文件读写、暂停恢复 OpenClaw 后自动自愈、真实模型问答均通过 |
| **多端界面验收** | 同一 Android 浏览器核验 `384px` / `390px` / `1280px` 三种视口及浅色 / 深色主题，无水平溢出与离线断图 |
| **待社区/后续扩展验证** | 独立局域网 PC 实测、整机断电恢复、其他 NAS 固件、iOS 客户端与纯蜂窝网络专项验收 |

完整部署步骤、离线缓存指南与逐项真机验收记录请参阅 [**控制台部署与验收手册**](docs/console-deploy.md)。

---

## 文档与源码索引

| 分类 | 文档与入口 |
| --- | --- |
| **完整部署与运维** | [控制台部署与真机验收手册](docs/console-deploy.md) · [一键安装脚本](scripts/install.sh) |
| **原生 DSH 单独部署** | [原生 DSH 部署教程](docs/deploy-dsh.md) · [DSH 转发插件与启动示例](examples/dsh-relay/README.md) · [DSH 架构图](docs/assets/dsh-app-relay.svg) |
| **应用商店** | [使用与上架指南](docs/app-store.md) · [独立 GitHub 商店仓库](https://github.com/JiyeHoo/nas-app-store) |
| **扩展与进阶方案** | [容器 SSH over WebSocket 设计方案](docs/container-ssh.md) · [DSH 模板清单](templates/dsh/manifest.json) |
| **源码与测试** | [核心引擎](packages/core) · [网关插件](packages/plugin) · [守护进程](packages/daemon) · [前端界面](packages/ui) · [CLI](packages/cli) · [自动化测试](test) |

---

## 许可证与声明

- 本项目为**社区第三方开源项目**，非迅雷官方出品，由社区独立维护，面向自托管与管理个人设备的用户。
- 控制台源码采用 [MIT 许可证](LICENSE) 开源，各上游应用和组件沿用各自的许可证。
- DeepSeek Harness 应用卡片采用其官方 Web 应用清单中的鲸鱼图标，详见 [图标来源与许可说明](packages/ui/assets/deepseek-harness/README.md)。
