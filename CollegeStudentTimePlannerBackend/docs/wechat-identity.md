# 微信用户唯一 ID

本模块只识别当前小程序中的微信用户。小程序调用 `wx.login`，将一次性 code 发送到后端；后端调用微信 `code2Session`，以 `(AppID, OpenID)` 查找或新建业务 UUID。重复登录、服务重启或并发首次登录都复用数据库中已保存的 ID。OpenID 只在当前小程序中有效，不将不同小程序的同名 OpenID 合并。

## 接口

`POST http://127.0.0.1:3000/api/auth/wechat/login`

请求头：`Content-Type: application/json`

```json
{"code":"wx.login 返回的新 code"}
```

成功状态 `200`：

```json
{"userId":"a5726ba8-d273-4f2f-a38e-b166fc6c27ed","accessToken":"JWT","tokenType":"Bearer","expiresIn":3600}
```

失败响应：

```json
{"error":{"code":"INVALID_WECHAT_CODE","message":"微信登录凭证已失效，请重试"}}
```

| HTTP 状态 | 错误码 | 处理方式 |
| --- | --- | --- |
| 400 | INVALID_REQUEST | code 缺失、空值、过长，或 JSON / 请求格式有误 |
| 401 | INVALID_WECHAT_CODE | 重新调用 wx.login 获取新 code，不复用旧 code |
| 503 | WECHAT_NOT_CONFIGURED | 后端检查本地 AppID / AppSecret 配置 |
| 502 | WECHAT_UNAVAILABLE | 微信服务或网络暂不可用，稍后用新 code 重试 |
| 503 | DATABASE_UNAVAILABLE | 检查数据库状态，稍后重试 |
| 503 | AUTH_UNAVAILABLE | 会话签发或存储不可用，检查服务后用新 code 重试 |

每次冷启动重新识别用户；失败时不把历史缓存或随机数当作当前用户身份。`userId` 只标识用户，不能作为后续访问用户数据的鉴权凭证。现已支持一小时 Bearer、`GET /api/auth/me` 和 `POST /api/auth/logout`，详见 [会话鉴权](session-auth.md)；尚未开放业务读写接口。

## 配置和数据

- `WECHAT_APP_ID`：与小程序项目匹配的 AppID。
- `WECHAT_APP_SECRET`：小程序后台 AppSecret，仅配置于后端 `.env`。
- `AUTH_SIGNING_KEY`：独立会话签名密钥，先运行 `scripts/Initialize-Auth.ps1` 安全生成，不显示秘密。
- `BACKEND_PORT`：Docker 在本机发布的端口，默认 3000。
- `BIND_ADDR`：宿主机运行时监听地址，默认 `127.0.0.1:3000`；容器内由 Compose 设置为 `0.0.0.0:3000`。
- 服务器启动时运行 `migrations/` 中的 SQLx 迁移，表 `users` 只有 UUID、AppID、OpenID 和创建时间，以 AppID / OpenID 的区分大小写唯一索引保证身份一致。
- 后端不保存昵称、头像、手机号，不保存或返回微信 session_key，不将 AppSecret、code 或微信响应写入日志。可选昵称与头像由前端按 userId 存在本地，可跳过，不改变身份 ID；目前没有资料上传或云端资料读写接口。测试中的微信响应由本机模拟服务提供，不支持生产环境绕过微信验证。

默认 Docker 端口仅绑定本机。微信开发者工具可使用本机地址；真机不能把 `127.0.0.1` 当作电脑，后续真机调试需另外配置可达监听地址和接口域名。体验版及正式版需使用已配置的 HTTPS 合法域名。

## 验证

完整 Compose 服务现包含密钥库与 Vault，首次启动及 Vault 重启后先按 [后端启动说明](../README.md) 运行初始化 / 解封脚本。以下身份模块测试也可单独依赖已启动的业务 MySQL。

```powershell
cargo fmt --check
cargo test --locked
# 本地 MySQL 已启动并配置 .env 后，验证持久化、并发和小程序隔离
cargo test --locked database_identity_is_stable_concurrent_and_scoped_to_the_app -- --ignored
```

Windows 缺少链接器时，可以使用 Docker 的构建阶段：

```powershell
docker build --target builder -t college-student-time-planner-backend-check .
docker run --rm --network college-student-time-planner_default --env TEST_MYSQL_HOST=mysql --mount "type=bind,source=$($PWD.Path)\.env,target=/app/.env,readonly" college-student-time-planner-backend-check cargo test --locked --release database_identity_is_stable_concurrent_and_scoped_to_the_app -- --ignored
```

数据库验证使用随机测试 AppID，并在成功后清理这些测试身份。真实微信联调仍需配置有效 AppSecret，并从微信开发者工具获取当次真实 code。
