# 通过 NAS 中继访问自托管网页

家里有人想在手机上看 NAS 里的家庭视频时，可以用同一个浏览器入口浏览授权目录、点开视频、拖动进度条。媒体站沿用设备已有的访问链路，每个服务拥有独立的路径和登录会话。

## NE200 已验证的范围

| 场景 | 已验证的结果 |
| --- | --- |
| 局域网 | NE200 上的 DSH 原生网页可访问。 |
| Android 跨网 | 手机接入与 NAS 不同的网络，直连 NAS 局域网地址超时。迅雷私有云 Android 1.1.34 的中继在 App 转到后台后仍可使用，通过手机本机 `127.0.0.1:5050` 打开了 DSH 登录页。 |
| DSH 会话 | 同一台 Android 手机上，经过该中继登录返回 `204`，页面和 API 返回 `200`，签名 WebSocket 握手返回 `101`。浏览器读到了真实模型列表，并在 DSH Shell 中确认容器架构为 ARM64。 |

`127.0.0.1:5050` 指当前 Android 手机的本机入口。新手机、纯蜂窝网络以及其他 App 或固件版本仍需分别验证。上述验收覆盖了 DSH 网页和会话，可作为本项目添加固定服务路由的参考。通用应用注册、任意端口转发以及媒体文件播放尚未验收。迅雷官网列出的产品能力包括内置 OpenClaw 和远程访问。 [迅雷私有云 NE200](https://xlnas.xunlei.com/)

## 怎样接入一个新服务

在用户已获设备和网关管理权限的前提下，为服务配置一条明确的路径和一个固定上游。例如给媒体站使用 `/openclaw/media/`，在 NAS 容器里把它反向代理到同一网络命名空间内的固定回环监听。调用方只选择已登记的服务路径。上游地址在配置里固定，浏览器参数只描述该服务的资源。OpenClaw `v2026.6.1` 的插件接口支持前缀 HTTP 路由和可选的 WebSocket 升级。实际可用性取决于网关是否启用插件，以及厂商中继是否转发这条路径及所需方法。 [对应版本的插件接口](https://github.com/openclaw/openclaw/blob/v2026.6.1/src/plugins/types.ts#L2103-L2129) · [路由分发实现](https://github.com/openclaw/openclaw/blob/v2026.6.1/src/gateway/server-http.ts#L725-L742)

- **子路径**。把页面、静态资源、API、播放器和字幕地址统一放在服务前缀下。访问无尾部斜杠的入口时跳到带斜杠的版本。若后端在根路径提供服务，中继只去掉这一条固定前缀，并校验浏览器可见的 `Host` 和 `Origin`。服务需要 WebSocket 时，通过同一路径转发升级和会话凭据。 [DSH 原生网页反向代理约定](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.2/docs/user/guide/public-deployments.md)
- **会话**。浏览器登录时用一次性或短时凭据换取该服务的会话。用服务专用的 `HttpOnly` Cookie，把 `Path` 限定到本服务前缀。HTTPS 入口使用 `Secure`，同源页面可采用 `SameSite=Lax`。目录、海报、字幕和每次媒体请求都校验会话。网关凭据由网关层使用，服务只接收自己的会话。切换客户端时重新登录。书签、错误页面和日志只保留干净地址。 [HTTP Cookie 语义](https://www.rfc-editor.org/rfc/rfc6265#section-4.1.2) · [SameSite 属性](https://httpwg.org/http-extensions/draft-ietf-httpbis-rfc6265bis.html#name-the-samesite-attribute)
- **受信入口**。Android 优先验证已授权的 App 本机中继。需要远程电脑或浏览器直接访问时，使用登录受控且有可信证书的 HTTPS 入口，例如位于家庭局域网内的 Tailscale Serve 反代。路由器保持现有端口配置，访问只授予应当能看媒体的人。浏览器的回环安全上下文只作用于发起访问的设备。 [浏览器安全上下文](https://www.w3.org/TR/secure-contexts/#is-origin-trustworthy) · [Tailscale 私有 HTTPS 服务](https://tailscale.com/docs/solutions/host-private-server-docker)

同一个协议、主机和端口下，不同子路径仍共享浏览器的同源权限。Cookie 的 `Path` 只限制发送范围。给家庭成员或访客提供访问时，如果服务会渲染他们可控的主动内容，把它放到独立的浏览器来源，避免与管理员的 OpenClaw 和 DSH 页面共用同源脚本权限。 [HTTP Cookie 的 Path 属性](https://www.rfc-editor.org/rfc/rfc6265#section-4.1.2.4)

## 家庭媒体站设计

第一版只做一个用户已授权的媒体目录。登录后页面显示可播放文件，点开后用浏览器原生播放器观看。目录和播放接口只提供读取能力，不提供上传、删除、改名或目录管理。每个媒体文件在服务端获得一个资源 ID，页面只传 ID，服务负责解析到允许目录下的普通文件。解析时校验最终路径边界，拒绝指向目录外的符号链接，查询失败时显示清晰的不可用状态。

示例路由可用 `GET /openclaw/media/` 打开页面，`GET /openclaw/media/api/items` 列出资源 ID 和显示标题，`GET /openclaw/media/stream/<id>` 播放文件。网页从同一前缀加载海报、字幕和样式。完整文件路径只在服务端用于查找文件。

### 文件来自哪里

先在设备管理界面确认用户授权的实际目录，再以运行服务的身份核对目录和样片是否可读。NAS 宿主机上的目录、App 中的分享名和容器看到的路径可能不同。已有 DSH 工作区健康只说明 DSH 的文件访问可用。媒体服务应接入一个明确授权的只读挂载，且只扫描该目录。支持配置 Docker 的环境可用只读 bind mount，NE200 厂商固件支持哪些挂载由设备管理界面决定。服务以普通用户运行。 [Docker 只读 bind mount](https://docs.docker.com/engine/storage/bind-mounts/#use-a-read-only-bind-mount)

将索引和缩略图缓存放在单独且经验证可持久化的目录。容器重建后，原媒体保持可读，索引丢失可根据源目录重建。授权目录没挂载或打不开时，页面提示存储不可用，避免误显示为空库。如果固件无法给容器授权读取媒体，可以在家里另一台常开的电脑用迅雷官方 Samba 挂载授权目录，由那台电脑运行媒体站并提供私有 HTTPS 入口。 [迅雷官方 Samba 连接说明](https://help.xunlei.com/7176/c814/2c4b/d805)

### 播放、拖动和兼容性

媒体接口用原文件流式响应，原生 `<video controls preload="metadata">` 打开同源地址。普通 `GET` 返回 `200`，`HEAD` 提供元数据。对可满足的单段 Range 请求返回 `206`，保留准确的 `Content-Range`、`Content-Length`、`Content-Type` 和 `Accept-Ranges: bytes`。单段字节区间的端点均包含在内，无交集时返回 `416` 和 `Content-Range: bytes */文件长度`。中继应保留范围和条件请求头，按下游可接收的速度转发，浏览器取消旧请求时停止读取对应字节。必须实测拖动进度条后浏览器会发起新范围请求，且仍能鉴权并继续播放。 [HTTP 范围请求](https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests) · [HTTP 206 响应](https://www.rfc-editor.org/rfc/rfc9110.html#name-206-partial-content)

验收样片先选 MP4 容器、H.264 视频和 AAC 音频，在目标浏览器和 Android WebView 上确认实际播放。文件扩展名不能确定内部编码。遇到兼容问题先检查容器、视频和音频编码。若音视频编码兼容而封装不兼容，可以在受控的机器上离线重新封装。确需转码时，先准备一份兼容版本并评估耗时、存储开销和画质。本设计不依赖 NE200 的实时编码能力。 [Android 媒体格式](https://developer.android.com/media/platform/supported-formats) · [浏览器容器与编码参考](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/Containers) · [FFmpeg 重新封装](https://ffmpeg.org/ffmpeg.html#Streamcopy)

外网播放首先看家庭网络上行和中继的持续吞吐，还要看 App 切到后台后能维持多久。单路平均码率为 `6 Mb/s` 时，两路约需 `12 Mb/s` 的持续吞吐，另外留出码率峰值和网络波动的余量。顺序播放和跨段拖动分别记录首帧等待、卡顿和连接中断情况。未测到稳定数据前，以单人直接播放为验收目标。

### 生命周期和版本

服务跟随受支持的网关扩展或设备服务生命周期启动，启动时检查指定挂载、上游监听和登录配置。App 进入后台、网络切换、网关重启、NAS 重启以及权限变化都要用新会话复测。升级 App 或固件后，先确认原 OpenClaw、DSH 和新媒体路径的实际响应，再检查登录和播放。关闭媒体服务时只移除该服务的路由和临时缓存。

## 验收清单

以下在开发者自己的环境完成。使用一段自制短视频测试，避免用真实媒体和生产凭据，不下载外部素材，不发布服务或修改 NAS。

- [ ] 使用本机测试入口载入目录和播放器。未登录时，页面、目录接口、海报和媒体地址均拒绝访问。登录后刷新页面和静态资源，地址仍在媒体前缀下。
- [ ] 确认测试服务只读取所选目录。未知 ID 与指向授权目录外的符号链接均无法访问。停用测试挂载时显示存储不可用。
- [ ] 在浏览器开发者工具里只查看请求状态和响应头。用两段相距较远的小范围确认 `206` 和正确的偏移，再用越界范围确认 `416`。不将响应保存到磁盘。
- [ ] 顺序播放样片，再拖到靠后位置，确认播放器发起新的 Range 请求并继续播放。关闭页面后确认上游停止读取。
- [ ] 如已有用户授权的 App 测试环境，分别验证同网和异网的同一只读路径。记录 App、固件和浏览器版本，以及实际收到的页面和 Range 状态。未组合验证的网络和客户端保留为待验收。
