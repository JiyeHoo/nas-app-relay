<div align="center">
  <img src="packages/ui/relay.svg" width="56" height="56" alt="">
  <h1>迅雷 NAS 应用中心</h1>
  <p><strong>在电脑和手机上打开同一个 NAS 工作区，把文档、图片和音乐留在机械硬盘。</strong></p>
  <p>NAS App Relay 是为迅雷私有云 NE200 适配的开源应用管理台。它接入设备已有的 OpenClaw 网关，把应用安装、访问入口和数据目录放在一起。</p>
  <p><a href="#安装到-ne200"><strong>安装到 NE200</strong></a>　·　<a href="https://github.com/JiyeHoo/nas-app-relay/releases/latest">下载最新版</a>　·　<a href="#截图">截图</a>　·　<a href="docs/console-deploy.md">部署手册</a>　·　<a href="LICENSE">MIT 许可证</a></p>
</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/console/dashboard-dark.png">
    <img src="docs/assets/console/dashboard-light.png" width="100%" alt="迅雷 NAS 应用中心宽屏首页，上方显示设备性能和硬盘余量，下方可打开已关联的 DeepSeek Harness 工作区">
  </picture>
  <br>
  <sub>NE200 真机画面 · Android 浏览器宽屏布局 · <a href="docs/assets/console/mobile-home.png">查看手机首页</a></sub>
</p>

## 截图

**迅雷 NAS 应用商店** · 浏览应用、接入已有服务，或导入离线安装包。

[![PC 模式的迅雷 NAS 应用商店，按分类展示应用卡片和离线安装入口](docs/assets/console/desktop-store.png)](docs/assets/console/desktop-store.png)

**访问与转发** · 查看电脑和手机各自经过哪条通路打开同一个 NAS 应用。

[![PC 模式的访问流向图，电脑与手机分别连接到网关和 DeepSeek Harness](docs/assets/console/desktop-routes.png)](docs/assets/console/desktop-routes.png)

**工作区迁移** · 从检查目录、复制文件到恢复运行，四个阶段的结果都可以回看。

[![PC 模式的工作区迁移进度面板，四个阶段均已完成](docs/assets/console/desktop-storage-migration.png)](docs/assets/console/desktop-storage-migration.png)

## 主要功能

**装一个新应用，或继续用已有的。** 商店支持一键安装 DeepSeek Harness（DSH）。NAS 联网不便时，可以导入官方离线包，校验通过后再安装。已经运行 DSH 的设备可以关联原服务，继续使用原书签、会话和文件。FileBrowser、Memos、Navidrome 和相册目前提供模板预览。已有的网页服务可以通过向导接入。[安装与接入指南](docs/console-deploy.md)

**把大文件放在迅雷文件管理能找到的地方。** 在「存储与设置」选择已授权的共享文件夹，新应用的工作区和离线包默认写入数据盘的 `NAS应用数据` 目录。已有托管应用可以单独迁移，完成后仍保留原目录。程序、密钥和 DSH 私有会话保存在系统盘。[数据盘设置](docs/console-deploy.md#迅雷-nas-数据盘与系统盘)

**看清 NAS 还能跑多少东西。** 首页显示 CPU、内存和硬盘余量，托管应用卡片可查看各自的 CPU 和内存占用。设备提供 GPU 读数时展示实际占用，这台 NE200 显示最近一分钟的系统负载。启动、暂停、升级和回到旧版本都在应用管理页。

## 安装到 NE200

先确认 Android 迅雷私有云能打开这台 NAS 的 OpenClaw。安装需要在 **OpenClaw Gateway 所在的 Linux 环境**使用同一系统用户操作，准备好 OpenClaw CLI、Node.js **24.9.0 或更高版本**和一个私有持久化目录。

1. 在容器中取得源码。离线设备可在电脑上[下载 3.0 安装包和校验文件](https://github.com/JiyeHoo/nas-app-relay/releases/tag/v3.0.0)，传到 NAS，按部署手册校验并解压，然后在项目根目录执行第 2 步。

   ```sh
   git clone --branch v3.0.0 --depth 1 https://github.com/JiyeHoo/nas-app-relay.git
   cd nas-app-relay
   ```

2. 将示例地址换成电脑实际访问 OpenClaw 的地址，并确认私有目录能跨容器重启保留。下面的方式由 Gateway 托管应用中心。

   ```sh
   export NAS_RELAY_ROOT="$HOME/.openclaw/nas-relay-console"
   export NAS_RELAY_LAN_ORIGIN="http://192.168.1.20:8080"
   NAS_RELAY_MANAGE_DAEMON=1 sh scripts/install.sh
   ```

3. 重新加载 Gateway，使用自己的 Gateway Token 登录。在「存储与设置」选好数据盘，再去商店安装第一个应用。

   | 从哪里打开 | 操作 |
   | --- | --- |
   | 家里的电脑 | 在实际 OpenClaw 地址后加 `/openclaw/console/`，如 `http://192.168.1.20:8080/openclaw/console/`。 |
   | Android 手机 | 在迅雷私有云打开这台 NAS 的 OpenClaw 并保持连接，用**同一部手机**的浏览器打开 `http://127.0.0.1:5050/openclaw/console/`。这里的 `127.0.0.1` 指手机。 |

## 设备验证

3.0.0 已部署到迅雷 NE200 的 Linux ARM64 容器，**107 项自动化测试全部通过**。在真实共享硬盘上导入约 99 MB 的离线包、安装独立 DSH、迁移工作区并切回后，两处文件内容一致，原有 DSH 入口仍能打开。界面在同一台 Android 浏览器上检查了 384、390 和 1280 像素三种宽度，覆盖浅色和深色主题。[部署与验收记录](docs/console-deploy.md)

## 文档与源码

| 想了解什么 | 入口 |
| --- | --- |
| 安装、升级、离线包和故障排查 | [控制台部署手册](docs/console-deploy.md) |
| 手动部署单个 DSH，或维护原有入口 | [原生 DSH 部署](docs/deploy-dsh.md) · [转发示例](examples/dsh-relay/README.md) |
| 了解控制台的组成 | [网关插件](packages/plugin) · [管理服务](packages/daemon) · [存储与运行管理](packages/core) · [网页界面](packages/ui) |
| 查看模板或回归用例 | [DSH 安装清单](templates/dsh/manifest.json) · [自动化测试](test) |
| 研究容器 SSH 的接入方式 | [SSH 设计方案与验收步骤](docs/container-ssh.md) |

本项目由社区独立维护，面向管理自己设备的用户。控制台采用 MIT 许可证，各上游应用沿用各自的许可证。

DeepSeek Harness 应用卡片使用官方 Web 应用清单中的鲸鱼图标。[图标来源与许可](packages/ui/assets/deepseek-harness/README.md)
