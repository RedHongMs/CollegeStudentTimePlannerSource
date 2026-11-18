# 会话鉴权

后端使用 `jsonwebtoken 12`（`rust_crypto`）签发和验证 HS256 JWT，不自行实现签名。会话有效期一小时，无刷新令牌；过期后用新的 `wx.login` code 登录。`userId` 是标识，服务端仅从验证后的令牌和数据库会话确定访问主体。

## HTTP 契约

| 路由 | 请求 | 成功 |
| --- | --- | --- |
| `POST /api/auth/wechat/login` | JSON `{"code":"新的微信临时 code"}` | 200，`{"userId":"UUID","accessToken":"JWT","tokenType":"Bearer","expiresIn":3600}` |
| `GET /api/auth/me` | `Authorization: Bearer <accessToken>` | 200，`{"userId":"UUID"}` |
| `POST /api/auth/logout` | 同上 | 204，无正文；撤销当前会话 |

登录错误沿用 [微信身份接口](wechat-identity.md)。受保护路由缺少、格式错误、签名错误、过期或已撤销凭证，均返回 `401`、`WWW-Authenticate: Bearer` 和 `{"error":{"code":"AUTH_REQUIRED","message":"请重新登录后再试"}}`。会话库不可用返回 `503 AUTH_UNAVAILABLE`，不能将数据库错误视为认证成功。响应设置 `Cache-Control: no-store`。URL / JSON 中的 userId 或 token 不作为认证材料；重复 Authorization 头拒绝。

JWT 固定 HS256，校验签名、发行者 `time-planner-backend`、受众 `time-planner-miniprogram:<AppID>`、到期时间、签发时间、一小时跨度、用户及会话 UUID，并在业务 MySQL 检查会话存在且未过期。数据库只保存会话 ID、所属用户及到期秒数，不保存原始 Bearer。成功登录时清理已过期会话；其他未到期会话不受本次退出影响。没有“退出全部设备”接口。

前端仅在内存保存凭证，冷启动重登；凭证只通过 Authorization 发给配置的后端，不进入 URL、日志、chat 或本地缓存。401 清除对应失效会话，后续使用新 code 重登，不自动重放业务写请求。退出网络失败只说明本地凭证已清除，不能宣称服务端已撤销。正式环境使用 HTTPS。

## 初始化与密钥保管

复制并配置 `.env` 后，运行：

```powershell
.\scripts\Initialize-Auth.ps1
.\scripts\Initialize-KeyStorage.ps1
docker compose up -d --build --wait
```

初始化脚本用系统密码学随机数生成 32 字节，以 64 位十六进制写入忽略的 `.env` 中的 `AUTH_SIGNING_KEY`，不显示内容。已有合法值保留；仅缺失、空值或示例占位符会初始化。独立于微信 AppSecret、数据库密码及 Vault 数据主密钥；不要手填公开的测试密钥。应用缺少或配置错误时拒绝启动。

重新部署时保留签名密钥；受控更换它会使所有旧 JWT 失效，需要用户重登，不改变数据加密密钥和历史密文。当前不支持同时接受新旧签名密钥，也未提供自动轮换。签名密钥和仍有效的 Bearer 都是秘密，不输出到调试控制台或分享整个 globalData。JWT 内容只编码，不加密，不放昵称、OpenID 或事件正文。

## 范围与验证

鉴权不代表用户同意上传。`GET /api/data/{recordId}` 继续固定 501；没有事件云端读写，也未接通内部加密存储。昵称头像和事件仍按账号在前端本地保存。

`scripts/Test-KeyStorage.ps1` 覆盖签名、算法、发行者/受众、过期/未来签发、无凭证和重复凭证拒绝；真实 MySQL 配合本地模拟微信服务验证签发、账号稳定性、从会话取主体、单会话退出及另一会话继续有效。它不代替真实微信登录验收；真实 AppSecret 仍需用户仅在本地配置。
