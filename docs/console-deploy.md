# 在 NE200 上部署迅雷 NAS 应用中心

本指南面向有 OpenClaw 管理权限的迅雷 NAS 用户。在 NE200 的 OpenClaw 环境装好应用中心 3.0 后，可以从手机打开已有 DSH，也能从商店新装一个独立工作区，把文档、图片和离线包存进 NAS 共享文件夹。

## 安装控制台

### 准备设备与安装文件

1. 在 Android 的迅雷私有云中选中自己的 NAS，确认原 OpenClaw 页面能打开。准备设备的 Gateway 管理员令牌，用于首次登录。
2. 在运行 Gateway 的容器内打开终端，以 Gateway 的 Unix 用户执行安装。容器需有 Node.js 24.9.0 或更高版本、可运行的 `openclaw` 命令，以及重载 Gateway 的权限。控制台守护进程、插件与应用要能通过同一回环网络通信。
3. 将整份项目源码放入容器，进入含 `scripts/install.sh` 的项目根目录。也可以从 [GitHub Releases](https://github.com/JiyeHoo/nas-app-relay/releases) 下载对应版本的安装包和 `SHA256SUMS`，放在容器的同一个临时目录中，校验后解压。

```sh
sha256sum -c SHA256SUMS
tar -xzf nas-app-relay-console-v3.3.0.tar.gz
cd nas-app-relay
```

### 安装并重载 Gateway

下面使用 NE200 验收时的私有目录，实际部署可改为容器中当前用户拥有的持久化系统盘目录。安装器会创建专用目录并检查属主及 `0700` 权限。更新已有控制台时，沿用原来的 `NAS_RELAY_ROOT`，原有应用登记、凭据和任务记录都在其中。把局域网示例替换成电脑访问这台 OpenClaw 时的协议、主机和端口。

```sh
export NAS_RELAY_ROOT=/home/node/.openclaw/nas-relay-console
export NAS_RELAY_LAN_ORIGIN=http://192.168.1.20:8080
NAS_RELAY_MANAGE_DAEMON=1 sh scripts/install.sh
export PATH="$NAS_RELAY_ROOT/bin:$PATH"
nas-relay doctor
```

脚本会报告环境检查结果、配置备份位置（有配置变更时）和控制台地址。`NAS_RELAY_MANAGE_DAEMON=1` 让插件在 Gateway 加载后自动启动守护进程。按现有服务管理方式重载 Gateway，已打开的 OpenClaw 和 DSH 网页会短暂断开。在 NE200 上，可从 Android 迅雷私有云进入「OpenClaw → 配置调整 → 服务管理」，暂停后选择「恢复运行」，等原 OpenClaw 页面重新可用。

### 从手机或电脑登录

| 使用设备 | 怎么打开 |
| --- | --- |
| Android 手机 | 保持迅雷私有云与这台 NAS 的 OpenClaw 连接，在**同一部手机**的浏览器输入 `http://127.0.0.1:5050/openclaw/console/`。这里的回环地址由迅雷 App 提供，如设备已配置其他中继端口，使用实际端口。 |
| 家里电脑 | 在原有 OpenClaw 的局域网来源上打开 `/openclaw/console/`。按上面的示例，完整地址为 `http://192.168.1.20:8080/openclaw/console/`。 |

输入 Gateway 管理员令牌。首次进入「我的应用」后，到「存储与设置」核对数据目录、电脑地址与手机地址。然后可以[关联已有 DSH](#已有-dsh-先登记按需接管转发)、[安装独立 DSH](#安装独立-dsh-并管理版本)，或[接入已运行的网页](#接入已运行的网页应用)。安装、升级和回退进度都在顶栏「安装进度」中。

<details>
<summary>更新、独立守护进程与离线准备</summary>

- **更新控制台。** v3.3.0 起可在「存储与设置 → 应用中心版本与更新」查看和手动安装新版。更早的版本使用同一个私有目录重新执行一次安装，随后重载 Gateway。代码位于 `console-releases/<sha256>/`，CLI 和守护进程从 `current` 启动。Gateway 加载与本次版本对应的插件目录。改写配置前会用 OpenClaw 验证候选配置，并将备份保存到 `state/backups/`。回退控制台代码时，要同时恢复对应的插件加载路径和 `current` 指向。
- **交给已有服务管理器。** 已有独立守护进程正在监听时，插件会使用该实例。要长期独立托管，可执行 `NAS_RELAY_MANAGE_DAEMON=0 sh scripts/install.sh`、重载 Gateway，再让服务管理器随容器启动 `$NAS_RELAY_ROOT/bin/nas-relayd`。临时可在单独终端运行 `nas-relay serve`。若从已有服务管理器移交给 Gateway，先停用原服务的自动启动和当前实例。重装时不指定变量会沿用此前的托管设置。
- **访问地址。** 在可信局域网或已有 HTTPS 入口登录。管理 API 默认监听容器回环端口 3099。仅当已有代理会省略端口时，在「存储与设置」的高级网络选项填写对应主机名。日常安装托管应用、开关应用入口无需重载 Gateway。
- **离线准备。** `NAS_RELAY_NO_OPENCLAW_EDIT=1 sh scripts/install.sh` 可提前放置代码并初始化私有目录，之后还需在 Gateway 环境执行完整安装。控制台页面、图标、二维码和使用指南随程序提供。NAS 无法下载应用制品时，可先[导入官方离线包](#nas-离线安装-dsh)。

</details>

## 迅雷 NAS 数据盘与系统盘

打开「存储与设置」查看控制台在容器内实际识别出的数据卷。先在 Android 迅雷私有云的 OpenClaw 配置中授权 NAS 文件夹。发现可写数据卷后，新应用默认在该卷的 `NAS应用数据` 下创建专属工作区。要换位置，在数据盘卡片选择文件夹；要单独更改一个新应用的位置，在商店详情里选择。管理员也可以在守护进程的环境中用 `NAS_RELAY_DATA_MOUNTS=/path/one,/path/two` 指定数据卷。

| 在哪里找 | 保存的内容 |
| --- | --- |
| 迅雷私有云文件管理 → 已授权的共享目录 → `NAS应用数据` | 托管应用的工作区各有自己的文件夹，文档、图片和音乐可从这里打开或备份。新导入的离线包保存在 `_cache` 中，使用前会重新核对 SHA-256。其他有该目录写权限的用户也能修改工作文件。 |
| Gateway 容器的 `$NAS_RELAY_ROOT` | 控制台状态与密钥、应用程序和保留版本、运行环境，以及 DSH 私有的会话和模型设置。系统盘实际占用还取决于版本、日志和旧缓存。 |

首次安装时如果容器尚未挂载可写数据卷，默认使用系统盘。已经选定的数据盘掉线时，页面会提示目录不可用。先在迅雷私有云恢复授权或挂载，再重试需要该目录的操作。

更改默认位置影响新安装与新导入，不会批量搬动已有应用。托管应用可在管理页切换自己的工作目录。新位置会复制工作区文件，原位置保留。切回已有位置时使用在那里保留的文件。复制工作区期间，运行中的应用会暂停，复制完成后恢复运行。开始前先保存正在编辑的内容。可在顶栏「安装进度」跟踪迁移，关闭页面后仍可回来查看。由原方式运行的 DSH、手动接入的网页继续在原服务管理数据。

## NAS 离线安装 DSH

1. 在能联网的设备上，打开当前版本的 `templates/dsh/manifest.json`，按版本从对应的 `url` 下载官方安装包。NE200 可选 `0.2.2-rc.2` 下的 Linux ARM64 独立 wheel。
2. 将文件复制到 NAS 上控制台能读取的目录。若控制台运行在容器内，请使用已挂载目录里的绝对路径；路径各级目录和文件都应为实际位置。
3. 打开「迅雷 NAS 应用商店 → 导入离线安装包」，选择应用版本和安装包类型，填写文件路径，点击「校验并导入缓存」。校验失败时，页面会提示检查版本或文件。
4. 在应用商店中选择同一版本和安装方式，继续安装。也可执行以下命令安装一个独立实例。

```sh
nas-relay install dsh --app-id dsh-test --version 0.2.2-rc.2 --strategy python-wheel --lan --no-mobile
```

导入会逐块计算 SHA-256，与模板匹配后将制品保存到所选数据根目录的 `_cache/<sha256>`。使用系统盘时，制品保存到 `$NAS_RELAY_ROOT/state/artifacts/<sha256>`。安装器会再次校验缓存；检测到损坏时，重新导入完整官方文件，再重试安装任务。

Linux ARM64 的 wheel 策略需要 Python 3.10+、`venv` 标准库和兼容该 wheel 的 glibc。控制台使用 `python3 -m venv --without-pip` 创建独立环境，再用 Python 标准库安装已校验的 wheel。npm 方式同样支持导入主安装包，其余依赖需由本地 npm 缓存或可访问的 registry 提供。

<details>
<summary>高级选项：通过命令行准备安装包缓存</summary>

在 Gateway 的 Unix 用户下设置实际安装包路径，然后运行下面的脚本。它使用已部署控制台的模板清单和同一套文件校验，将 Linux ARM64 wheel 导入缓存。适合在浏览器尚未接入时使用。

```sh
export DSH_WHEEL_FILE=/path/to/deepseek_harness_runtime_bin-0.2.2rc2-py3-none-manylinux_2_28_aarch64.whl
node --input-type=module - <<'PRELOAD'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
const root = process.env.NAS_RELAY_ROOT
const core = file => pathToFileURL(join(root,'current/packages/core',file)).href
const {listTemplates} = await import(core('template-loader.mjs'))
const {importArtifact} = await import(core('artifact-cache.mjs'))
const result = await importArtifact(root,{
  templateId:'dsh',version:'0.2.2-rc.2',strategy:'python-wheel',sourcePath:process.env.DSH_WHEEL_FILE,
},listTemplates())
console.log('已导入',result.sha256)
PRELOAD
```

</details>

## 接入已运行的网页应用

1. 在「迅雷 NAS 应用商店」点「接入其他应用」。选一个图标，填写名称、英文短标识和本机端口。控制台会在自己的网络环境连接 `127.0.0.1` 检查首页。服务需已启动，端口为 1024–65535，且未被平台或已关联的应用占用。
2. 选择由控制台加登录保护，或使用应用自己的登录页。选择后者时，先确认未登录的用户无法直接查看文件、数据或操作接口。若预检提示网页资源使用了根地址，按应用说明将基础路径设为 `/openclaw/apps/<短标识>/`。上游已经按该路径提供服务时，勾选保留访问前缀。
3. 核对生成的地址和电脑、手机开关，完成接入后在「我的应用」登录验证。原有服务继续由它自己的容器或进程管理器启停。「访问与转发」可随时关闭入口；在卡片详情取消关联会移除控制台书签和转发规则。

只接入管理员本人信任的网页和前端代码。应用与控制台使用相同的浏览器来源，应用页面中的脚本共享这个来源的浏览器权限。要承载来自第三方用户的网页代码，应使用独立的域名或来源隔离。DSH 工作区还允许登录者操作授权目录和终端，分配目录时应核对可读写的范围。

桌面侧栏「使用指南」和手机顶部「?」可离线查看新手步骤、手机连接图解和接入说明。安装、升级及回退的进度在右上角「安装进度」中查看。

### 管理员上架新模板

在部署源码的 `templates/<id>/manifest.json` 声明模板，参考现有 DSH 的目录和字段。目录名与 `id` 一致，使用小写英文短标识。每个版本声明已审核的 npm 或 Python wheel 制品、官方 HTTPS 地址和 SHA-256，并在 `defaultVersion` 指定默认版本。包源目前支持 npm 官方注册表和 Python 官方文件站。管理员应核对上游发布者、来源和制品内容，再随控制台重新打包部署。

商店自动读取已上架模板的 `icon`、`category`、`categoryLabel`、`highlights`、`firstUseHint`。旧模板可省略这些展示字段。商店根据模板声明的进程适配器、启动器和当前系统架构显示操作。支持一键托管的程序须满足现有 DSH 适配器的启动命令、就绪探针与登录流程。FileBrowser、Memos 等有独立启动方式的网页可先通过原方式部署，再使用「先手动接入已有服务」关联。若同一版本发布了多个架构的安装包，离线导入表单会显示适合当前设备的选项，并验证所选文件对应的官方摘要。

## 已有 DSH 先登记，按需接管转发

在「迅雷 NAS 应用商店」点「接入其他应用」。顶部探测条发现原 DSH 后，点「一键关联」即可从首页打开原 `/openclaw/dsh/`。面板会核对旧插件配置、本机 DSH 的未登录响应和可用的私有交换凭据。完成关联后，旧服务继续负责进程和转发，原迅雷 App 入口也可继续使用。

```sh
nas-relay adopt dsh --detect
nas-relay adopt dsh --readonly
nas-relay route check dsh
```

若原安装具备可交换的私有凭据，面板可接管其访问控制。先核对「存储与设置」中的电脑、手机地址及省略端口的主机名与旧配置一致，再通过应用详情确认接管，或运行 `nas-relay adopt dsh --takeover`。保存返回的备份路径，按原方式重新加载 Gateway。新旧书签 `/openclaw/apps/dsh/` 和 `/openclaw/dsh/` 均应进入同一个外部 DSH。DSH 的运行、工作目录及模型密钥继续由原服务管理。添加新的外部地址时，在原服务中核对 DSH 的 `--trusted-host`。

**撤销接管。** 先核实此次备份和当前 OpenClaw 配置之间的改动。若此后已修改过其他配置，只恢复旧插件的启用状态，将统一插件的 `legacyDshMount` 改回 `false`，保留期间的其他更改。用 `openclaw config validate --json` 验证后重新加载 Gateway，确认原 DSH 登录页恢复，再移除面板中的外部转发登记，并按需重新只读登记。操作全程使用外部实例原有的服务管理方式。

## 安装独立 DSH 并管理版本

在「迅雷 NAS 应用商店」打开 DeepSeek Harness 详情，核对工作区和访问设备，再点「立即安装」。如需指定版本或安装方式，展开详情里的高级选项。默认开启家里电脑访问。若已有 DSH，给新实例填写另一个英文短标识，下面的示例使用 `dsh-test`。

```sh
nas-relay templates list
nas-relay install dsh --app-id dsh-test --lan --no-mobile
nas-relay list
nas-relay route check dsh-test
```

默认工作区跟随「存储与设置」选中的数据卷。选择系统盘时，示例实例使用 `$NAS_RELAY_ROOT/apps/dsh-test/workspace`；DSH 配置与会话在该实例的私有 `home/`。在 DSH 的模型设置中配置模型供应商，登录后测试一条真实回复。通过 CLI 可查看任务、重试失败步骤和管理托管版本。

```sh
nas-relay tasks list
nas-relay stop dsh-test
nas-relay start dsh-test
nas-relay upgrade dsh-test --version 0.2.2-rc.5
nas-relay rollback dsh-test
```

若从 CLI 开启手机渠道，可运行 `nas-relay route enable dsh-test --channel mobile --restart`。其中 `--restart` 表示同意在更新信任主机时重启托管的 DSH。任务失败后，从 `nas-relay tasks list` 复制原任务 ID，使用 `nas-relay tasks show <任务ID>` 查看日志，处理错误后执行 `nas-relay tasks retry <任务ID>`。

升级可选版本以当前模板清单为准。默认版本 0.2.2-rc.2 提供 npm 包与 Linux ARM64 wheel，0.2.2-rc.5 提供 npm 包。升级中出现异常时，查看任务的失败阶段、恢复结果与运行日志。卸载指令 `nas-relay uninstall dsh-test` 用于移除测试实例并保留默认数据目录。需要永久删除该实例数据时，再单独核对实例名与清理选项。

## NE200 与 Android 实机验收记录

### 3.0 在 NE200 上的结果

2026 年 12 月 2 日，在 NE200 的 Linux ARM64 容器部署 3.0.0，用 Android 迅雷私有云连接并从同机浏览器完成下列操作。

| 场景 | 真机结果 |
| --- | --- |
| 安装与回归 | NE200 完整回归共通过 107 项，0 项跳过。发布时换用官方 Web 应用清单中的 192 像素 PNG，图标集成另做专项验证。 |
| 性能和存储 | 读取到 4 核 CPU、约 4.04 GB 内存、约 56 GB 系统盘和 2.95 TB 共享卷。GPU 利用率传感器不可用时，首页显示最近一分钟的系统负载。 |
| 离线安装 | 在手机商店导入 99.24 MB 的官方 ARM64 wheel。共享盘缓存的完整 SHA-256 与模板一致，新 DSH 在数据盘建好工作区并启动。 |
| 迁移与恢复 | 从手机将托管应用迁至另一共享目录，确认两份中文名文件内容一致，切回后恢复原工作区。 |
| 手机访问和布局 | 切换独立应用的手机入口时，电脑入口保持开启。Android 实机检查 26 组页面、主题和视口。1280 像素宽的布局由同一台手机浏览器调节视口验证，独立电脑的局域网访问仍待本版实测。 |
| 原服务与清理 | 验收用的临时实例和两个测试工作区已清理。原 DSH 首页返回 HTTP 200，原插件配置摘要与部署前一致。 |

<details>
<summary>展开查看 1.0 的部署历史</summary>

2026 年 12 月 2 日在 NE200 持久卷安装了控制台，由 OpenClaw 2026.6.1 托管守护进程。设备使用 ARM64、Node.js 24.16.0 和 Python 3.11.2。原 DSH 采用首批插件配置，只读登记后逐项核对了以下结果。

| 真机操作 | 观察结果 |
| --- | --- |
| 通过 Android 浏览器登录控制台 | 手机直连原 NAS 局域网地址超时，迅雷私有云 1.1.34 中继仍可打开控制台，登录后看到了外部 DSH 卡片。 |
| 核对入口与备份 | NAS 内访问局域网控制台登录页返回 HTTP 200 和已加载的路由版本。安装前生成了 0600 配置备份。 |
| 复查原 DSH | 旧插件配置摘要与安装前相同。手机中继继续提供原生 DSH 登录页，原工作区终端在重新连接后可用。 |
| 安装独立 DSH | 设备直连 PyPI 超时。在 NAS 上校验官方 ARM64 wheel 的 SHA-256 并放入制品缓存后，重试原安装任务成功。新实例使用独立工作区，安装期间旧 DSH 可用。设备的 Python 无需安装 pip。 |
| 手机实时连接与文件 | 从 Android 迅雷私有云的「服务管理」暂停并恢复 OpenClaw 后，在同机浏览器打开独立 DSH。WebSocket 握手返回 101，浏览器收到应用数据帧。在 DSH 终端创建文件，再从「工作区文件」打开，预览内容与写入内容一致。原 DSH 同样能登录并打开终端。 |
| 最终版回归和服务恢复 | 最终安装包在 NE200 容器上串行运行全部 71 项测试，全部通过。再次通过 Android 迅雷 App 暂停并恢复 OpenClaw，托管 DSH 自动重试一次后进入运行状态。此前建立的测试文件仍可读取。已核对 Gateway 加载当前版本目录，原 DSH 插件配置摘要与更新前一致。 |
| 模型与交付状态 | Android 浏览器通过旧 DSH 的已有模型配置发送「37 加 25」并收到回复「62」。独立验收实例用默认的保留数据选项卸载成功。手机控制台最终只显示运行中的原 DSH，已记录本次真机验证。 |

同日保存的 1.0 历史记录还包括 macOS ARM64 独立环境的以下结果。

| 通过的本地流程 | 观察结果 |
| --- | --- |
| 部署与登录 | OpenClaw 2026.6.1 加载统一插件。未登录返回 401，管理员登录获得控制台专用 Cookie。 |
| 安装、升级和回退 | 通过 CLI 安装官方 npm 包 0.2.2-rc.2，升级到 0.2.2-rc.5 后回退。三个任务均成功，手机渠道完成开启、确认重启和关闭。 |
| 从控制台打开 DSH | 网关换取 DSH 原生会话，DSH 页面和脚本返回 200，实时连接的 WebSocket 握手返回 101。 |
| 重启并恢复 | 重启隔离的网关与守护进程，DSH 自动恢复运行，配置目录和工作目录里的验收文件仍然存在。启用 Gateway 托管后，实际 Gateway 启动了控制台，管理 API 返回 200；关闭 Gateway 后，控制台监听随之关闭。 |
| 手机布局和二维码 | 在 390px 宽度检查底部导航，从实际页面生成的二维码读回了不含凭据的手机入口地址。 |

新建 DSH 实例需在实例内设置自己的模型供应商。此次真实回复使用原实例的配置。整台 NAS 断电重启、独立局域网电脑访问和首次使用者走查仍待验收。

</details>

### 在其他设备上复验

在同一台设备上分别记录固件、Gateway 版本、Android 机型、迅雷 App 版本、网络、应用 ID 与路由版本。以下项目均需现场逐项填写实际结果。旧版独立 DSH 示例的实测记录见[部署教程](deploy-dsh.md)。

| 验收场景 | 操作 | 通过条件 |
| --- | --- | --- |
| 原入口回归与控制台登录 | 打开原 OpenClaw 页面，再用无痕窗口访问控制台；在登录前访问控制台 API | 原页面可用，控制台显示登录，未登录 API 返回 401 |
| 只读登记 | 对旧 DSH 完成探测和登记，再打开原书签 | 原会话及文件仍在，管理模式为外部只读，旧 OpenClaw 配置与路由版本均保持原值 |
| 外部转发接管 | 保存备份路径、重新加载 Gateway，从新旧书签分别登录 | 两个路径均进入同一 DSH，新规则修订号匹配，外部服务持续运行 |
| 干净安装 | 以新 ID 安装到隔离目录，在右上角查看操作记录 | 四阶段成功，局域网入口正常，未勾选的手机渠道关闭 |
| 运行与数据 | 发送一次模型请求，在专用测试目录创建并读取一个文件，重启托管应用与守护进程 | 收到真实回复，保存的对话和测试文件仍可用，终端目录正确，服务按目标状态恢复 |
| 升级与回退 | 测试实例安装清单中的另一版本，然后执行回退 | 页面、当前版本、旧版记录和本机健康探针对应，工作区及会话保留 |
| 入口热更新 | 分别启停局域网和手机渠道；若提示更新信任主机，确认后复查 | 应用完成必要重启，Gateway 无需重启，关闭的渠道禁止访问，另一渠道仍可用 |
| 手机跨网络 | Android 关闭直连 NAS 的 Wi-Fi，用迅雷私有云打开对应设备的 OpenClaw 并保持转发；同一部手机的浏览器打开「手机打开」给出的完整地址 | 手机登录成功，模型回复、文件和终端可用，实时连接持续工作。通过后再点击「我已测通」 |
| 安全卸载与原有服务 | 在面板卸载独立测试实例，保留默认数据，回访旧 DSH 与原 OpenClaw | 测试路由移除，数据仍在，其他实例与原入口可用 |

Android 中继常见地址为 `http://127.0.0.1:5050`。这是**手机本机**的地址，须由同一手机上的迅雷 App 提供服务。若原 OpenClaw 经 App 也无法打开，先检查设备授权和中继端口；若只有 DSH 异常，查看「检查入口」里的鉴权、Host 与规则版本结果。电脑上的五步诊断完成后，手机项目仍需真机测试。
