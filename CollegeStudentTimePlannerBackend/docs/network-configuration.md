# 网络地址与内网穿透

前后端各用本目录 `.env`，互不复制。后端文件含秘密，前端只生成公开 API 地址。已有 `.env` 保留原值，按示例补充缺失项；修改环境配置后需要重新生成前端配置、重新编译小程序，后端 Compose 需要重新创建服务才能生效。

## 前端连接后端

前端 `CollegeStudentTimePlanner/.env`：

```dotenv
API_BASE_URL=http://127.0.0.1:3000
API_RELEASE_BASE_URL=
```

`API_BASE_URL` 用于开发/预览，`API_RELEASE_BASE_URL` 用于体验/正式版，后者要求 HTTPS。所有请求共用这个基址，`/api/auth/wechat/login` 等相对路径仍固定；不要在基址附加这些路径。具体生成命令见前端说明。配置值会进入小程序包，只能放公开地址，不能放 AppSecret、数据库密码、JWT 签名密钥或 Vault 令牌。

穿透服务配置为 HTTPS 公网入口转发至 `http://127.0.0.1:3000`，然后将对应公开 HTTPS 基址填入前端环境项即可。后端保持本机绑定，无须为穿透改为 `0.0.0.0`。若改了 `BACKEND_PORT`，同时修改穿透目标端口；路径原样透传，含 Authorization 头。

当前小程序使用 `wx.request`，需要 HTTP/HTTPS 服务。底层走 TCP 不表示任何 TCP 隧道地址都能直接填写；纯 TCP 入口还需要正确提供 HTTP/TLS、域名与证书，UDP 隧道不能用于这些请求。正常体验版还需符合微信 HTTPS request 合法域名、证书及备案要求；开发调试绕过校验不代表体验版已经合规可用。参考 [微信网络说明](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)。

## 后端 `.env` 配置表

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `BACKEND_BIND_HOST` | `127.0.0.1` | Docker 发布 API 的宿主机地址；穿透运行在本机时保持此值 |
| `BACKEND_PORT` | `3000` | 宿主机 API 端口，也是穿透目标端口 |
| `BACKEND_CONTAINER_PORT` | `3000` | 容器内 Rust 端口，发布映射与健康检查同步使用 |
| `BIND_ADDR` | `127.0.0.1:3000` | 直接在宿主机运行 Rust 时的监听地址；Compose 在容器内按上述端口监听 |
| `MYSQL_HOST` / `MYSQL_PORT` | `127.0.0.1` / `3306` | 宿主机 Rust 连接业务数据库；`MYSQL_PORT` 同时是 Compose 发布端口 |
| `MYSQL_BIND_HOST` | `127.0.0.1` | 业务库发布到宿主机的地址，与 API 穿透无关 |
| `DOCKER_MYSQL_HOST` / `DOCKER_MYSQL_PORT` | `mysql` / `3306` | Docker 后端和集成测试连接业务库的目的地址 |
| `DOCKER_KEY_MYSQL_HOST` / `DOCKER_KEY_MYSQL_PORT` | `key-mysql` / `3306` | Docker 后端和集成测试连接密钥库的目的地址 |
| `KEY_MYSQL_PORT` | `3306` | 宿主机 Rust 启用密钥库连接时的目的端口，配合 `KEY_MYSQL_HOST`；后者未配置则不启用内部存储 |
| `KEY_MYSQL_DATABASE` / `KEY_MYSQL_USER` | `planner_keys` / `planner_keys` | 密钥库名称与应用账号，Compose 和测试共用；已有卷不能仅改 env 就变更数据库账号 |
| `VAULT_ADDR` | `http://vault:8200` | 后端和 Docker 集成测试访问 Vault 的私有基址；直接宿主机运行需另有可达私有地址 |
| `WECHAT_SESSION_URL` | `https://api.weixin.qq.com/sns/jscode2session` | 后端到微信的 code2Session 上游，正常使用保持官方值，不能填自己的 API 穿透地址 |

数据库账号、密码、微信和会话配置仍在同一个后端 `.env`。Docker 目的地址项只改变客户端连接目标，不会自动变更 MySQL 服务监听端口、创建外部数据库或更改既有卷的账户。容器本地 MySQL 健康检查、Vault CLI 和 Vault 私有监听端口仍随其容器服务配置，不走公网穿透。Vault 的公告地址由 `VAULT_ADDR` 提供。

微信上游会接收 AppSecret，因此启动校验要求 HTTPS、无 URL 用户信息、无查询参数和 fragment；错误不回显配置内容。所有请求禁用重定向。不将微信上游指向不受信任服务。

## 修改及验证

```powershell
# 若 Vault 配置变更触发容器重建，使用原恢复材料解封，保留所有卷
.\scripts\Initialize-KeyStorage.ps1
# 从后端目录，加载 .env 并重建/创建服务，不输出完整环境配置
docker compose up -d --build --wait backend
# 默认地址；若修改过 BACKEND_PORT，相应调整此验证地址
Invoke-RestMethod http://127.0.0.1:3000/health
.\scripts\Test-KeyStorage.ps1
```

后端环境项会由 Compose 注入运行容器。地址修改后从手机测试公开 HTTPS `/health`，再检查登录/会话；实际微信登录仍需有效 AppSecret。鉴权令牌只放 Authorization，不放 URL 或日志。

本模块仅解耦配置，不启动公网隧道、不修改防火墙、不开放数据库/Vault。后端业务取数仍固定 501，本地记录仍不自动上传；后端可达不代表已实现云端同步。
