# 通过授权中继访问容器 SSH

这个设计让有权限的设备管理员使用 OpenSSH 登录 NAS 上的普通容器账户。电脑可通过管理员提供的 WSS 入口连接。Android 上的 SSH 客户端可尝试复用同一台手机上已经授权的迅雷 App 本地中继。当前方案只完成设计，专用路由、客户端适配器和 Android 实际 SSH 链路均待实现或验收。

实施前先确认现有容器管理入口允许安装和运行对应架构的 `sshd`，能创建普通账户，并有可持久化的目录。登录权限按容器内的文件权限授予。给 SSH 账号独立的 UID 和工作目录，避免授予 DSH 或 OpenClaw 的凭据目录、Docker socket 和宿主机管理权限。`DisableForwarding` 限制 OpenSSH 自带的转发，账户从 shell 发起的其他连接仍由容器策略限制。 [OpenSSH DisableForwarding](https://man.openbsd.org/sshd_config.5#DisableForwarding)

## 连接方式

```text
OpenSSH
  → ProxyCommand 适配器
  → 已授权入口 /openclaw/ssh-ws
  → OpenClaw Gateway 插件
  → 容器内 127.0.0.1:2222
  → sshd 验证 SSH 公钥
```

OpenClaw 插件使用官方 `registerHttpRoute` 注册固定路径 `/openclaw/ssh-ws`，匹配方式为 `exact`，由 `handleUpgrade` 接收无查询参数的 `GET` WebSocket 升级。每个通过鉴权的 WebSocket 只连接一次配置中的固定目标 `127.0.0.1:2222`。容器的 SSH 端口不需要发布到 NAS 网络。客户端始终使用预先配置好的入口，路径或请求参数无需携带目标地址。 [OpenClaw 2026.6.1 HTTP 路由文档](https://github.com/openclaw/openclaw/blob/v2026.6.1/docs/plugins/architecture-internals.md#gateway-http-routes) · [包含升级处理的接口定义](https://github.com/openclaw/openclaw/blob/v2026.6.1/src/plugins/types.ts#L2103-L2129)

适配器把标准输入收到的 SSH 字节作为二进制 WebSocket 消息发出，再把收到的二进制消息原样写到标准输出。诊断信息写到标准错误。插件双向转发字节，保留顺序并处理读取背压，避免缓冲无限增长。任一端关闭时清理同一连接的另一端。设置握手超时、并发上限和有界缓冲，拒绝文本消息。 [OpenSSH ProxyCommand](https://man.openbsd.org/ssh_config.5#ProxyCommand) · [WebSocket 数据帧](https://www.rfc-editor.org/rfc/rfc6455.html#section-5.6)

## 鉴权和入口

第一层使用此路由专用的随机高熵 Bearer Token。示例设计使用 `auth: "plugin"`，由插件校验 `Authorization: Bearer …` 后再升级并连接容器。将 Token 保存在管理员私有的权限为 `0600` 的文件或已有机密存储里，由适配器读取。只在 Upgrade 请求头发送 Token，避免把它写入 URL、命令参数和日志。路由不读取登录 Cookie。 [OpenClaw 插件路由鉴权](https://github.com/openclaw/openclaw/blob/v2026.6.1/docs/plugins/architecture-internals.md#gateway-http-routes)

第二层由 SSH 完成。客户端先核对容器的 SSH 主机公钥，再证明持有普通账户对应的私钥。容器存放用户公钥，私钥留在客户端。两种凭据分别授权进入中继和登录账户，可独立撤销。 [OpenSSH 客户端配置](https://man.openbsd.org/ssh_config.5) · [OpenSSH 服务端配置](https://man.openbsd.org/sshd_config.5)

- **Host**。按部署环境逐项允许准确的主机和端口。只有现场确认外层代理会省略端口时，才增加同一主机的精确无端口别名。直接校验实际收到的 `Host`，禁止通过任意 `X-Forwarded-Host` 扩大范围。
- **Origin**。客户端适配器采用非浏览器握手，省略 `Origin`。此专用路由只接受缺省 `Origin` 的握手，拒绝带值或 `null` 的请求。省略此头只是协议约定，Bearer 校验仍然必需。无需调整 Gateway 的全局浏览器 Origin 策略。 [WebSocket 客户端握手](https://www.rfc-editor.org/rfc/rfc6455.html#section-4.1)
- **PC 入口**。用已授权的 WSS 地址，并校验其 TLS 证书。HTTP Upgrade 携带 Bearer，发生在内层 SSH 建立加密会话之前。WSS 负责保护这段握手。
- **Android 入口**。先在迅雷 App 中完成设备授权，再由同一台手机上的原生 SSH 客户端及适配器连接 `ws://127.0.0.1:5050/openclaw/ssh-ws`。只在确认 App 正连接到预期 NAS，而且 App 到 NAS 的中继能够保护外层 Authorization 并转发所需数据后使用。此前分别验证了 DSH 登录 POST 携带 Authorization 和 DSH 会话 WebSocket。此 SSH 路由需要另验携带 Authorization 的 Upgrade 和双向二进制消息。 [本仓库 DSH 部署记录](deploy-dsh.md#4-从电脑和-android-打开)

## 配置示意

以下是容器内独立 SSH 服务的配置片段。请为服务准备普通账户 `nas-shell`，给它分配独立的持久化 home 或工作目录，并通过文件权限和容器挂载只授予所需的访问范围。服务配置、主机密钥和账户公钥放在持久卷，主机私钥限制为服务管理员可读。只把需要登录的用户公钥加入账户的 `.ssh/authorized_keys`。 [OpenSSH sshd_config](https://man.openbsd.org/sshd_config.5)

```sshconfig
Port 2222
ListenAddress 127.0.0.1
HostKey /srv/nas-services/container-ssh/ssh_host_ed25519_key
AllowUsers nas-shell
PermitRootLogin no
PubkeyAuthentication yes
AuthenticationMethods publickey
AuthorizedKeysFile .ssh/authorized_keys
PasswordAuthentication no
KbdInteractiveAuthentication no
StrictModes yes
DisableForwarding yes
```

客户端示例使用固定的 SSH 主机别名。下面的 `ssh-ws-adapter` 和它的 `nas-container` 配置是占位项，须由后续实现提供。配置中由管理员指定 WSS 入口或已验证的 App 本机入口，以及私有凭据文件。 [OpenSSH ProxyCommand 和 HostKeyAlias](https://man.openbsd.org/ssh_config.5#ProxyCommand)

```sshconfig
Host nas-container
    HostName nas-container.invalid
    Port 2222
    User nas-shell
    IdentityFile ~/.ssh/nas-container_ed25519
    IdentitiesOnly yes
    HostKeyAlias nas-container
    UserKnownHostsFile ~/.ssh/known_hosts_nas_container
    StrictHostKeyChecking yes
    ProxyCommand /absolute/path/to/ssh-ws-adapter --profile nas-container
```

在已经信任的管理环境里取得服务器主机公钥，用 `ssh-keygen -lf /srv/nas-services/container-ssh/ssh_host_ed25519_key.pub` 核对指纹，并以 `nas-container` 为名称把公钥录入客户端配置指定的 known_hosts 文件。容器重启后沿用同一把主机密钥。遇到主机密钥不符时先暂停连接，确认确实发生了计划内轮换。 [HostKeyAlias](https://man.openbsd.org/ssh_config.5#HostKeyAlias) · [StrictHostKeyChecking](https://man.openbsd.org/ssh_config.5#StrictHostKeyChecking)

如果需要 SFTP，可在专用 SSH 服务中单独启用 `Subsystem sftp internal-sftp`。通过同一个客户端配置执行 `sftp nas-container`，用测试文件验收读写权限。 [OpenSSH Subsystem](https://man.openbsd.org/sshd_config.5#Subsystem)

## 验收顺序

1. **容器内确认 SSH。** 实施后用 `sshd -t -f /path/to/container-sshd_config` 检查专用配置，再确认监听地址只有 `127.0.0.1:2222`。使用已核对的主机密钥和正确的用户私钥完成一次本地登录。
2. **验证网关路由。** 先在受控测试环境检查未携带或携带错误 Bearer 时拒绝升级，且插件尚未连接上游。验证错误 Host、带 Origin 和文本帧被拒绝。合法握手应返回 `101`，再用包含零字节的二进制样本验证双向一致性及关闭后的连接回收。
3. **验证实际 App 路径。** 从同一 Android 设备的 `127.0.0.1:5050` 经过已授权 App，确认它能把专用路径、Upgrade 和 Authorization 交给 Gateway，并能双向传输二进制消息。目前还没有这项链路证据。
4. **验证真实 SSH 会话。** 用客户端配置执行 `ssh nas-container id` 和 `ssh nas-container pwd`，确认实际登录的是普通容器账户，打开的是预期目录。若启用 SFTP，再传输一个测试文件并校验内容。重启后复查主机公钥指纹。

停用时先禁用 `/openclaw/ssh-ws` 并关闭该路由的活动连接，再撤销它的专用令牌。容器内 `sshd` 可以独立停用；移除某位用户的 SSH 公钥后，还应按需结束其已有会话。
