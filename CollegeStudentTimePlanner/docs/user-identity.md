# 微信用户唯一 ID

小程序启动时调用 `wx.login`，将一次性 `code` 发送至 Rust 后端。后端兑换当前小程序的 OpenID，并返回数据库中对应的固定 UUID。重复登录应返回同一用户 ID。

## 接口与使用

- `POST /api/auth/wechat/login`，请求 `{"code":"微信临时登录码"}`。
- 成功：HTTP 200，`{"userId":"UUID字符串","accessToken":"短期会话凭证","tokenType":"Bearer","expiresIn":3600}`，有效期单位为秒。
- 失败：非 200，`{"error":{"code":"错误码","message":"错误说明"}}`。
- 后续页面用 `import type { PlannerApp } from '../../app'` 引入类型，然后调用 `await getApp<PlannerApp>().ensureUserId()`。路径根据页面位置调整，并捕获失败。
- `globalData.identityStatus` 为 `idle/loading/ready/error`，错误说明在 `identityError`。并发调用共享同一次登录，失败后再次调用会重新获取 code。

ID 和 `globalData.session` 仅在当前运行缓存，每次冷启动重新识别。通过 `ensureSession()` 取得有效会话，5 秒内即将过期时重新调用微信登录，并发刷新只进行一次。原有 `ensureUserId()` 与资料、记录页面继续兼容。不持久化登录码、OpenID 或 accessToken；userId 仍仅用于标识。

`getApp<PlannerApp>().verifySession()` 使用 `GET /api/auth/me`，凭证只通过 Authorization 请求头发到已配置后端。401 或用户不一致时清理当前失效会话，下次由调用方重试，不自动重放业务写请求；旧凭证的迟到响应不会清除新会话。

`getApp<PlannerApp>().logout()` 调用 `POST /api/auth/logout`，正常返回 204，清除当前本机会话而不删除本地业务数据。网络失败也清除本机凭证，但会抛错说明服务端撤销未确认，旧凭证是否仍有效须由后端会话状态和过期规则决定。本模块不增加账号切换页面，也不启用云端同步。

## 本地联调

1. 后端在本地 `.env` 配置对应 AppID 的 `WECHAT_APP_SECRET`，启动 MySQL 与 Rust 服务，默认端口 3000。密钥只留在后端。
2. `config/api.ts` 的开发地址默认 `http://127.0.0.1:3000`。开发者工具本地调试需勾选“不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书”。
3. 微信开发者工具打开本小程序并重新编译。仅查看 `getApp().globalData.userId` 和 `getApp().globalData.identityStatus`，避免输出整个会话或凭证；成功时 ID 为 UUID 且状态为 `ready`。再次冷启动确认 ID 不变，切换微信用户确认 ID 不同。
4. 断开服务后重新编译，确认 ID 为空且状态为 `error`；恢复服务后执行 `getApp().ensureUserId()` 重试。

真机调试需将开发地址改为手机可访问的电脑地址，后端需允许该地址连接。体验版/正式版需填写 `PRODUCTION_API_BASE_URL`，使用已在微信后台配置的 HTTPS request 合法域名；未配置会报告错误。

## 验证

- `npm run check:identity`：检查本模块 TypeScript。
- `npm run test:identity`：用微信 API 模拟验证登录、并发去重、错误处理、重试和环境地址保护；不代替真实微信联调。
- 原项目全量类型检查仍有导航栏 `show` 参数隐式 any 的既有错误，本模块不修改该组件。
