# 使用应用商店与发布应用

从 NAS App Relay v3.1 开始，用户可以刷新独立的 GitHub 商店来获取新应用和版本。维护者在自己的应用仓库发布制品，再把清单和展示素材提交到商店。支持商店素材的控制台会在卡片上显示应用图标，在应用详情显示发布者上传的截图。 [商店仓库](https://github.com/JiyeHoo/nas-app-store) · [公开索引](https://raw.githubusercontent.com/JiyeHoo/nas-app-store/main/index.json)

## 在控制台安装应用

1. 使用当前发行版控制台和 Node.js 24.9.0 或更高版本。 [控制台安装说明](../README.md#install)
2. 在「应用商店」点击「刷新商店」。打开应用卡片，确认数据存放位置和访问渠道，再点击「立即安装」。
3. 在「安装进度」查看结果，完成后可在商店卡片或「我的应用」点「打开」。

也可以在运行控制台的环境中使用 CLI。

```sh
nas-relay templates refresh
nas-relay templates list
nas-relay install filebrowser --app-id files --lan --strategy single-binary
```

刷新失败时，控制台继续使用当前商店源的缓存。首次没有缓存时显示内置模板。「存储与设置 → 应用商店与 GitHub 下载」可配置自己的 GitHub 商店源和可信的 HTTPS 加速前缀。留空时直连。对已同步过的应用，也可在联网设备下载同版本制品，放到 NAS 可读取的目录，然后从「应用商店 → 导入离线安装包」校验导入。

## 在商店更新已安装的应用

1. 在 v3.2 或更高版本的控制台刷新商店。已托管的应用有兼容的新版本时，卡片会显示「有更新」。原来的「打开」入口仍可使用。
2. 点「更新」，核对当前版本与目标版本。安装同一款应用的多个实例时，在详情选择要更新的实例。确认后，控制台校验安装包并重启该应用，继续使用原有数据目录和访问地址。
3. 在「安装进度」查看结果。切换失败时，控制台会尝试恢复原版本。更新成功后，可从「我的应用 → 管理」回退到设备仍保留的版本。

安装和更新的进度页只显示当前任务。点页面顶部的进度入口可查看全部操作记录。在线下载时会显示已下载大小和当前速度，知道总大小时也会显示百分比。下载结束后可以继续查看校验、准备文件和启动阶段。看到「取消任务」时可以停止操作，控制台会清理临时制品。取消更新后，已安装版本和数据仍可使用。应用开始切换或启动后，请等待操作结果。

更新由用户确认后启动。当前使用稳定版时，商店只提示稳定更新。当前使用预览版时，也会提示版本号更高的预览版。商店按当前设备可以安装的版本判断。通过「接入已有网页」关联的应用由原服务负责更新。

## 更新应用商店本体

从 v3.3.0 开始，打开「存储与设置 → 应用中心版本与更新」查看当前版本。默认自动检查，发现兼容的新版本时会在顶栏提示。点开提示、查看改动和重启影响，再确认更新。每次安装都需要确认。如果暂时不想看到某个版本，可以选择「忽略此版本」，仍可从设置页更新。

切换版本时控制台与托管应用会短暂断开。控制台切换后若提示「待重载网关」，请在迅雷私有云进入「OpenClaw → 配置调整 → 服务管理」，暂停后恢复运行。切换失败时，控制台会尝试恢复上一版。设置页也提供上一版的手动回滚入口。

旧版用户需先从 GitHub 下载 v3.3.0，沿用原来的 `NAS_RELAY_ROOT` 运行 `sh scripts/install.sh` 并重载一次 Gateway。安装步骤见部署指南。 [发行包](https://github.com/JiyeHoo/nas-app-relay/releases) · [部署指南](console-deploy.md)

如果 NAS 无法连接 GitHub，在联网设备下载同一发行版的 `tar.gz` 和 `SHA256SUMS`，把安装包放到 NAS 可读取的位置，再从设置页选「离线包更新」。使用官方发布页提供的摘要。下载加速可用于安装包，自动检查从官方商店索引取得用于验证安装包的摘要。

### 发布应用中心新版本

1. 提升 `package.json` 的版本，完成测试后推送 `vX.Y.Z` 标签。发布工作流生成安装包、`SHA256SUMS` 和 `release-entry.json`。 [发布工作流](https://github.com/JiyeHoo/nas-app-relay/actions/workflows/release-console.yml)
2. 确认官方 Release 资产可下载且校验一致。在商店仓库的 `platform/nas-app-relay.json` 添加该发行条目，将 `channels.stable` 指向新版本，并保留最近五个版本以内。
3. 在商店仓库运行 `node scripts/build-index.mjs`，将清单和生成后的 `index.json` 一同提交 PR。合入后，客户端在下一次检查时收到提示。 [商店仓库](https://github.com/JiyeHoo/nas-app-store)

## 上架自己的应用

### 1. 上传 Release 制品

用目标 NAS 的架构和系统编译应用。NE200 使用 Linux ARM64，支持其他设备时可额外发布 Linux x64。为每个架构上传独立的可执行文件或 `.tar.gz`，并对实际上传的文件计算 SHA-256。控制台每个制品最多接收 384 MiB，同一版本的制品和校验值应保持固定。换制品时发布新版本。

```sh
sha256sum linux-arm64-my-app.tar.gz
```

### 2. 提交清单和展示素材

在商店仓库增加 `apps/<应用 ID>/manifest.json`。目录名和清单的 `id` 应一致，ID 以小写字母开头，可包含小写字母、数字和短横线，最长 63 个字符，末尾须为字母或数字。平台保留 `dsh`、`custom` 和 `relay-system-config`。可从 FileBrowser 清单复制结构。 [FileBrowser 清单](https://github.com/JiyeHoo/nas-app-store/blob/main/apps/filebrowser/manifest.json)

| 素材 | 提交方式 |
| --- | --- |
| 应用图标（必填） | 在清单旁上传 `icon.png` 或 `icon.webp`，两者选一，大小不超过 256 KiB。建议使用 256 × 256 的正方形图片。 |
| 应用截图（选填） | 上传到同目录下的 `screenshots/`。支持 PNG 和 WebP，最多 6 张，每张不超过 2 MiB。文件名用英文字母、数字、短横线或下划线，可以用 `01-home.png`、`02-settings.webp` 排序。 |

素材使用静态图片，单边不超过 4096 像素。截图可以在清单的 `screenshots` 中加标题。例如 `{"title":"应用首页","src":"screenshots/01-home.png"}`。图片会随公开仓库发布，请使用不含令牌、账号和私人内容的界面截图。清单里的 `icon` 可以继续指定一个内置后备图标。

| 清单字段 | 填写要点 |
| --- | --- |
| `defaultVersion` 与 `versions` | 设置首次安装时默认选中的版本，在 `versions` 内按版本列出各架构的制品。Linux AMD64 在清单中写 `x64`。如填写了 `supportedArch`，应覆盖所发布的架构。 |
| `versions[].strategies[]` | 类型选 `single-binary`，格式选 `raw` 或 `tar.gz`，`binary` 填安装目录内的相对路径。填公开 Release 的具体下载 URL 和 64 位小写 SHA-256。 |
| `runtime` | 使用 `process` 适配器、`generic-process` 启动器和 `127.0.0.1` 监听地址。服务在前台运行，在 `argsTemplate` 用 `{{BIND_HOST}}` 和 `{{PORT}}` 接收实际地址与端口。 |
| `runtime.readiness` | 提供应用启动后可访问的本机 HTTP 路径、期望状态码和等待时间。探针使用应用上游实际接收的路径。 |
| `routing` | 登录方式用 `relay-gateway-session`。应用自行处理路径前缀时设 `stripPrefix: false`，用 `{{MOUNT_PATH}}` 设置应用的基础路径。设为 `true` 时，网关先剥掉前缀再转发。发布前应验证页面资源和 API 都能从网关子路径打开。 |

如果应用使用 WebSocket，`routing.websocketPaths` 填写相对于挂载前缀的路径。例如浏览器连接 `/openclaw/apps/my-app/ws` 时，清单填写 `/ws`。

配置或数据库可放在 `{{HOME_DIR}}`，用户文件放在 `{{WORKSPACE_DIR}}`。应用以 Relay 的系统用户运行，请选择自己信任的商店源和制品。

`.tar.gz` 归档只接受普通文件和目录，最多 2,000 个成员，解压后的普通文件总量最多 384 MiB。清单的目标二进制必须是归档内的普通文件。

### 3. 验证上架

在商店仓库根目录用 Node.js 24 校验清单和素材，然后提交对 `main` 的 PR。维护者合并后，GitHub Actions 会生成并提交 `index.json`，记录素材路径、大小和 SHA-256。索引大小上限为 2 MiB，图片由控制台按需获取并校验。 [商店 Actions](https://github.com/JiyeHoo/nas-app-store/actions/workflows/build-index.yml)

```sh
node scripts/build-index.mjs
```

Actions 成功后，在公开索引中确认应用 ID、版本和素材记录。然后在控制台刷新商店，检查卡片图标和详情截图，在目标架构上安装并通过网关打开应用。 [公开索引](https://raw.githubusercontent.com/JiyeHoo/nas-app-store/main/index.json)

### 4. 向已安装用户发布更新

沿用原应用 ID，在应用仓库上传新版本的 Release 制品。在原清单的 `versions` 中追加版本号、各架构的下载地址和 SHA-256，保留已有版本的制品和指纹。希望新用户默认安装新版时，同时更新 `defaultVersion`。

商店比较已安装版本和 `versions`，选择版本号更高且适合当前设备的最高版本。索引更新后，用一个旧版本实例刷新商店，验证它能提示并完成更新，原有数据和地址仍可使用。
