<div align="center">

# NAS App Relay

**用迅雷私有云 App 访问运行在 NAS 上的原生 DeepSeek Harness。**

[![License MIT](https://img.shields.io/badge/license-MIT-2ea44f)](LICENSE)
[![Tested on NE200](https://img.shields.io/badge/tested%20on-Xunlei%20NE200-3563e9)](#已验证范围)
[![Example DeepSeek Harness](https://img.shields.io/badge/example-DeepSeek%20Harness-5f50b5)](docs/deploy-dsh.md)

[部署 DeepSeek Harness](docs/deploy-dsh.md) · [查看示例配置](examples/dsh-relay/README.md) · [容器 SSH 方案](docs/container-ssh.md)

</div>

## DSH 如何接入

如果你的 NAS 已经能通过迅雷私有云 App 访问 OpenClaw，且你有容器管理权限，可以在同一容器里启动 DSH，再由 OpenClaw 插件分配 `/openclaw/dsh/`。家里的电脑走 NAS 局域网地址，Android 手机可以复用 App 已建立的连接。

在 Android 上打开迅雷私有云，让它保持在后台。在同一部手机的浏览器地址栏输入 `http://127.0.0.1:5050/openclaw/dsh/`，登录后进入 NAS 上的 DSH 原生工作区。

[![DSH 访问架构图。Android 经迅雷 App，局域网浏览器直连 NAS，均由 OpenClaw 网关转发至容器里的原生 DSH Web。](docs/assets/dsh-app-relay.svg)](docs/assets/dsh-app-relay.svg)

这里有两个不同设备上的回环地址。手机的 `127.0.0.1:5050` 属于迅雷 App，NAS 容器的 `127.0.0.1:3089` 属于 DSH。OpenClaw 插件在中间转发页面、API 和 WebSocket。

## 从哪里开始

| 你的目标 | 看这里 |
| --- | --- |
| 先判断自家 NAS 能不能用 | [DSH 教程的部署前检查](docs/deploy-dsh.md#安装前确认) |
| 从零跑通 DSH 原生网页 | [DSH 部署教程](docs/deploy-dsh.md) |
| 查看启动和转发配置 | [DSH 启动脚本和插件示例](examples/dsh-relay/README.md) |

部署前，确认你能用现有的管理方式运行进程、安装本地 OpenClaw 插件，并给服务分配可持久化的目录。继而用当前手机 App 打开原有的 `/openclaw/`，确认你的固件和客户端确实提供这条中继。插件的 HTTP 路由和 WebSocket 升级均使用 OpenClaw 的公开接口。 [OpenClaw 插件路由文档](https://docs.openclaw.ai/plugins/architecture-internals/gateway-routes)

## 已验证范围

| 项目 | 状态 |
| --- | --- |
| 迅雷私有云 NE200、OpenClaw `2026.6.1`、Linux ARM64 DSH `0.2.2-rc.2` | 实机部署 |
| NAS 局域网与迅雷 Android App `1.1.34` 中继 | 已验证。测试手机直连 NAS 超时，仍可通过 App 中继访问 |
| DSH 登录、模型回复、文件预览、终端、WebSocket | 已验证。手机浏览器也已打开原生登录页 |
| 仓库里的启动脚本和插件 | 使用官方 DSH `0.2.2-rc.2` 运行时与本地模拟网关，验证了启动、登录、HTTP API 和 WebSocket |
| 其他 NAS 固件、其他 App 版本、仅蜂窝网络 | 待验证 |

实机部署用 OpenClaw 管理员令牌完成登录，再由 DSH 签发自己的浏览器会话。仓库示例沿用这条鉴权链路，并由启动脚本把 DSH 的原生启动凭据写入单独的私有文件。DSH 授予登录者操作工作区和终端的能力，因此本例面向设备管理员。 [DSH 原生 Web 的反向代理要求](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.2/docs/user/guide/public-deployments.zh.md)

## 容器 SSH 方案

SSH 可以通过独立鉴权的二进制 WebSocket 中继接入容器。方案包括客户端 `ProxyCommand`、只监听容器回环的 `sshd` 和公钥登录。Android App 对升级鉴权和 SSH 字节流的支持待实机验证。 [容器 SSH 方案与验收步骤](docs/container-ssh.md)

本项目是独立的自托管部署记录。示例由 [MIT 许可证](LICENSE) 授权，各上游应用和组件适用各自的许可证。
