# DSH 转发示例

这个示例面向已经能管理 OpenClaw 容器的设备管理员。按照 [DSH 部署教程](../../docs/deploy-dsh.md) 操作，并先替换示例中的目录和浏览器地址。

| 文件 | 用途 |
| --- | --- |
| [`start-dsh.mjs`](start-dsh.mjs) | 在前台启动官方 DSH Web，捕获它每次启动生成的凭据，并写入仅当前用户可读的文件 |
| [`openclaw.example.json`](openclaw.example.json) | OpenClaw 的配置片段，包含本地插件目录、上游端口和允许的浏览器来源 |
| [`plugin/`](plugin/) | 接管 `/openclaw/dsh/` 和登录交换路由，转发到容器内的 DSH |

两个进程应运行在相同容器网络内，并使用相同的 Unix 用户读取启动凭据。每条 `portlessHost` 都是一个**精确的**兼容值，仅在实测现有转发层会去掉 Host 中的端口时使用。启动脚本和 OpenClaw 配置中的端口、凭据文件路径需要对应。
