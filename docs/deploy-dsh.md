# 在 NAS 上部署 DeepSeek Harness Web

已有迅雷 NE200，想在网页中安装应用、管理数据盘或保留现有 DSH 入口，可以先看[迅雷 NAS 应用中心部署手册](console-deploy.md)。本篇介绍在容器中手动启动单个 DSH，并用独立插件接入 OpenClaw。

部署完成后，电脑和手机可以用浏览器打开运行在 NAS 上的原生 DSH Web，继续会话，并在授权的 NAS 工作目录里使用文件和终端能力。本文的验证环境是迅雷私有云 NE200、OpenClaw 2026.6.1、Linux ARM64 和 DSH 0.2.2-rc.2。Android 通过已获授权的 App 本地转发入口访问。其他固件、App 版本和网络环境请按下文分别验证。 [迅雷私有云 NE200](https://xlnas.xunlei.com/)

![手机和局域网浏览器访问 NAS 上 DSH 的路径](assets/dsh-app-relay.svg)

## 安装前确认

- 你已通过设备或部署环境提供的管理方式获得安装本地 OpenClaw 插件、运行服务和配置持久卷的权限。以下命令在 OpenClaw Gateway 所在的执行环境中运行。
- 已有可用的 OpenClaw 网页，且入口可以把 `/openclaw/dsh/`、`/openclaw/dsh-connect` 的 HTTP 请求，以及 `/openclaw/dsh/api/remote.mux` 的 WebSocket 升级交给 Gateway。DSH 与插件必须从同一网络环境访问同一个 `127.0.0.1`。
- 已准备一个持久化工作目录和一个持久化 DSH 配置目录。只将你希望模型读取或操作的 NAS 目录分配给 DSH，测试时先用空目录。
- 准备好自己的 OpenClaw Gateway 访问 Token 和一个 DSH 模型供应商的凭据。首次测试在受信局域网内进行。需要跨不受信网络使用时，从已认证且加密的入口进入。

## 1. 安装 DSH

把仓库放到 Gateway 可读的持久目录。下面的路径和局域网 IP 均为示例，按自己的环境替换。DSH 配置、工作目录和登录令牌目录应由服务进程用户持有。

```sh
export DSH_ROOT=/srv/nas-apps/dsh
export RELAY_REPO=/srv/nas-apps/nas-app-relay

umask 077
install -d -m 700 "$DSH_ROOT/home" "$DSH_ROOT/workspace" "$DSH_ROOT/run"
uname -m
node --version
```

如果容器内有 Git，且 `RELAY_REPO` 尚不存在，可以直接克隆。也可以在电脑上下载对应版本的源码，再将目录复制到持久卷。

```sh
git clone https://github.com/JiyeHoo/nas-app-relay.git "$RELAY_REPO"
```

**npm 安装。** Linux ARM64 一般显示 `aarch64`。官方 npm 包 `0.2.2-rc.2` 要求 Node.js 24.9.0 或更高版本。固定版本便于复现和回退。 [DSH npm 版本元数据](https://registry.npmjs.org/@deepseek-ai%2fdsh/0.2.2-rc.2)

```sh
npm install --prefix "$DSH_ROOT/runtime" --omit=dev --save-exact @deepseek-ai/dsh@0.2.2-rc.2
export DSH_BIN="$DSH_ROOT/runtime/node_modules/.bin/dsh"
```

**ARM64 wheel 备选。** 如果设备无法运行 npm 安装所需的原生依赖，可在兼容 `manylinux_2_28_aarch64` 的 Linux 上用 Python 3.10 或更高版本安装已验证的官方 wheel。wheel 提供 `dsh` 命令和独立运行时，运行该命令时需要显式设置 `DSH_HOME`。本仓库的启动脚本使用 Gateway 环境中的 Node.js。手动传输 wheel 时请核对 PyPI 发布的 SHA-256。任选一种安装方式即可。 [DSH ARM64 wheel](https://pypi.org/project/deepseek-harness-runtime-bin/0.2.2rc2/#files)

```sh
python3 -m venv "$DSH_ROOT/runtime-venv"
"$DSH_ROOT/runtime-venv/bin/python" -m pip install --only-binary=:all: deepseek-harness-runtime-bin==0.2.2rc2
export DSH_BIN="$DSH_ROOT/runtime-venv/bin/dsh"
```

两种方式都可以用同一条命令确认 Web profile 可用。

```sh
DSH_HOME="$DSH_ROOT/home" "$DSH_BIN" --profile web --help
```

## 2. 启动原生 DSH Web

从持久化目录启动。这里同时列出局域网和 Android 入口，仅保留自己确实使用的地址。首次可前台运行以确认启动成功，随后将同一命令和环境变量交给自己的服务管理器。 [DSH CLI 的 Web profile](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.2/apps/cli/reference/README.md#web-profile)

```sh
export DSH_HOME="$DSH_ROOT/home"
export DSH_WORKSPACE="$DSH_ROOT/workspace"
export DSH_LAUNCH_TOKEN_FILE="$DSH_ROOT/run/dsh-launch.token"
export DSH_PORT=3089
export DSH_TRUSTED_HOSTS=192.168.1.20:8080,127.0.0.1:5050

node "$RELAY_REPO/examples/dsh-relay/start-dsh.mjs"
```

[启动脚本](../examples/dsh-relay/start-dsh.mjs)把 DSH 绑定到 `127.0.0.1:3089`，将 `DSH_WORKSPACE` 用作进程的工作目录，并把 DSH 每次启动时生成的原生凭据写到指定的 `0600` 文件。让 Gateway 插件与启动脚本使用同一个文件路径和服务用户。启动脚本及 DSH 进程都交由部署环境认可的服务管理器管理，设置故障重启并在计划重启后做一次完整验收。避免同时启动两份实例，或把工作目录和配置目录放在容器的临时层。

模型凭据由 DSH 使用。可以在首次登录后的 DSH「设置 → 模型」中配置，或由服务管理器安全注入对应的环境变量，例如 `DEEPSEEK_API_KEY`。本例以 API Key 验证模型，浏览器账号授权的回调需要单独验收。OpenClaw 访问 Token 用于授权进入 DSH，原生启动凭据则由 NAS 内部的插件与 DSH 交换。请分别保管这三类凭据。 [DSH CLI 的凭据配置](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.2/apps/cli/reference/README.md#shared-deployment-behavior)

## 3. 加载 OpenClaw 插件

使用 `openclaw config file` 找到 Gateway 使用的配置文件，先做一份只有服务用户可读的备份。确认插件目录在持久卷上。仓库示例插件仅使用 Node.js 内置模块，可以直接加载。 [OpenClaw 2026.6.1 配置命令](https://github.com/openclaw/openclaw/blob/v2026.6.1/docs/cli/config.md)

把下列设置合并到现有配置中，保留原有的插件路径和配置。如果已设置 `plugins.allow`，把 `dsh-native-browser` 加入现有列表。两个浏览器来源必须填实际使用的协议、主机和端口。参考[完整示例](../examples/dsh-relay/openclaw.example.json)。 [OpenClaw 2026.6.1 本地插件加载](https://github.com/openclaw/openclaw/blob/v2026.6.1/docs/cli/plugins.md#install)

```json
{
  "plugins": {
    "load": {
      "paths": ["/srv/nas-apps/nas-app-relay/examples/dsh-relay/plugin"]
    },
    "entries": {
      "dsh-native-browser": {
        "enabled": true,
        "config": {
          "upstreamPort": 3089,
          "launchTokenFile": "/srv/nas-apps/dsh/run/dsh-launch.token",
          "browserOrigins": [
            { "origin": "http://192.168.1.20:8080", "portlessHost": "192.168.1.20" },
            { "origin": "http://127.0.0.1:5050", "portlessHost": "127.0.0.1" }
          ]
        }
      }
    }
  }
}
```

运行 `openclaw config validate --json`，然后按部署环境的正常方式重启对应 Gateway。用电脑重新打开原 OpenClaw 页面，确认它仍可访问，再继续测试 DSH。

插件为每个入口校验精确的 Host 和 Origin。实测的 NE200 局域网入口和 Android App 转发都会省略 Host 的端口，所以示例分别填写了局域网 IP 与 `127.0.0.1` 作为 `portlessHost`。只有观察到入口确实会省略端口时才保留该项，别名应与对应 Origin 的主机一致。浏览器 Origin 仍需包含实际端口。外层代理应转发 Gateway 登录请求的 Authorization 和 WebSocket Upgrade。

## 4. 从电脑和 Android 打开

| 设备 | 操作 |
| --- | --- |
| 电脑或同一局域网的手机 | 打开 `http://192.168.1.20:8080/openclaw/dsh/`，把主机和端口换成自己的 OpenClaw 局域网地址。 |
| Android 经 App 转发 | 在迅雷私有云 App 完成设备授权，打开该设备的 OpenClaw，保持本地转发可用。随后在同一台 Android 设备的浏览器打开 `http://127.0.0.1:5050/openclaw/dsh/`。先验证该地址下原 OpenClaw 路径可用，再验证 DSH。端口不同则使用实际入口，同步调整插件和 DSH 的信任配置。 |

首次打开会看到登录页。输入自己的 **OpenClaw Gateway 访问 Token**，页面会清空输入框并进入原生 DSH。登录请求经过 Gateway 鉴权，成功后浏览器收到 DSH 的原生 HttpOnly 会话 Cookie。之后的页面、API 和 WebSocket 仍由 DSH 验证该会话。 [OpenClaw 2026.6.1 插件 HTTP 路由](https://github.com/openclaw/openclaw/blob/v2026.6.1/docs/plugins/architecture-internals.md#gateway-http-routes)

## 5. 验收

1. **检查服务和登录保护。** 在 Gateway 所在环境运行 `curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3089/`，无会话时预期为 `401`。用浏览器访问外层 DSH 路由应进入登录页。未提供 Gateway Token 的登录 POST 应返回 `401`。启动失败时，可在服务环境中查看私有的 `$DSH_HOME/relay-runtime.log`。
2. **检查浏览器会话。** 登录成功后，页面和静态资源应正常加载。使用开发者工具时，可确认 `/openclaw/dsh-connect` 返回 `204`，`/openclaw/dsh/api/remote.mux` 的 WebSocket 握手返回 `101`。
3. **验证一次真实模型请求。** 在 DSH 中选择已配置的模型，新建会话并请求回复一句话。看到实际回复后再验收模型连通性。
4. **验证文件和终端。** 在授权的测试工作目录创建一个名为 `nas-dsh-check.txt` 的无敏感信息文件，用 DSH 打开它。在 DSH 终端运行 `pwd` 和 `cat nas-dsh-check.txt`，确认看到的是所配置的 NAS 工作目录和文件内容。
5. **验证跨重启。** 通过服务管理器重启服务，重新打开 DSH，确认可以登录、之前的会话仍在、工作目录仍可用。电脑和 Android 分别做一次验收。

在局域网电脑上可用下面的请求检查登录门槛。这里刻意不提供令牌，预期返回 `401`。

```sh
origin=http://192.168.1.20:8080
curl -sS -o /dev/null -w '%{http_code}\n' -X POST \
  -H "Origin: $origin" "$origin/openclaw/dsh-connect"
```

## 排查和回退

| 现象 | 优先检查 |
| --- | --- |
| DSH 地址返回 OpenClaw 页面或 `404` | 查当前 Gateway 是否加载插件，以及外层入口是否转发两个 HTTP 路径。`openclaw plugins inspect dsh-native-browser --runtime --json` 可检查本地注册，再用实际地址验证运行中的 Gateway。 |
| 登录返回 `401` | 核对输入的是当前 Gateway Token，以及入口是否保留 Authorization 请求头。 |
| 登录返回 `403` 或页面一直连接中 | 比较实际浏览器来源和 `browserOrigins`，再检查代理 Host、DSH `--trusted-host` 和 WebSocket Upgrade。如果原 OpenClaw 在 Android 转发上也打不开，先恢复 App 的授权连接。 |
| 登录返回 `503` 或页面返回 `502` | 检查 DSH 进程、回环端口、私有启动令牌文件的路径和权限。若仅模型失败，检查 DSH 模型凭据及 NAS 到供应商的出站连通性。 |

回退时，先停用 `plugins.entries.dsh-native-browser`，从 `plugins.load.paths` 删除本插件路径，并从现有允许列表移除本插件。验证配置后按原方式重启 Gateway。再停止 DSH 服务。保留 `DSH_HOME` 和工作目录，后续仍可恢复会话与文件。必要时用部署前的备份还原 Gateway 配置。

如果单个模型供应商需要特殊出站，可给该供应商配置单独的 API 地址或由管理员维护的专用代理。验收时检查 HTTPS 证书校验、流式响应，以及其他模型仍然可用。入口代理和出站模型代理属于不同环节。 [DSH 网络代理文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.2/docs/user/guide/network-proxy.md)
