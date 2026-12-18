# 微信用户唯一 ID

用户主动进入「设置 → 账户与云端 → 账户」登录时，调用 `wx.login` 将一次性 `code` 发送至 Rust 后端。后端兑换当前小程序的 OpenID，并返回数据库中对应的固定 UUID。重复登录应返回同一用户 ID。未批准自动云存时，启动和基础作息记录不触发登录，不依赖该接口。

## 接口与使用

- `POST /api/auth/wechat/login`，请求 `{"code":"微信临时登录码"}`。
- 成功：HTTP 200，`{"userId":"UUID字符串","accessToken":"短期会话凭证","tokenType":"Bearer","expiresIn":3600}`，有效期单位为秒。
- 失败：非 200，`{"error":{"code":"错误码","message":"错误说明"}}`。
- 后续页面用 `import type { PlannerApp } from '../../app'` 引入类型，然后调用 `await getApp<PlannerApp>().ensureUserId()`。路径根据页面位置调整，并捕获失败。
- `globalData.identityStatus` 为 `idle/loading/ready/error`，错误说明在 `identityError`。并发调用共享同一次登录，失败后再次调用会重新获取 code。

ID 和 `globalData.session` 仅在当前运行缓存；未批准自动云存的冷启动保持未登录，用户再次选择账号功能时才重新识别。若用户已明确批准本账号自动云存，启动会为该账号恢复会话及同步队列，账号不匹配则停止。通过 `ensureSession()` 取得有效会话，5 秒内即将过期时重新调用微信登录，并发刷新只进行一次。账户页主动登录使用 `verifySession()`，记录页使用独立本机缓存，不需要会话。不持久化登录码、OpenID 或 accessToken；自动云存仅保存已批准账号标记，见 [统一云存](cloud-storage.md)。

`getApp<PlannerApp>().verifySession()` 使用 `GET /api/auth/me`，凭证只通过 Authorization 请求头发到已配置后端。401 或用户不一致时清理当前失效会话，下次由调用方重试，不自动重放业务写请求；旧凭证的迟到响应不会清除新会话。

`getApp<PlannerApp>().logout()` 调用 `POST /api/auth/logout`，正常返回 204，清除当前本机会话而不删除本地业务数据。网络失败也清除本机凭证，但会抛错说明服务端撤销未确认，旧凭证是否仍有效须由后端会话状态和过期规则决定。本模块不增加账号切换页面，也不启用云端同步。

账户页提供“退出登录”，首页只保留「账户设置」文字入口。退出时停止自动队列、清除已批准账号的启动恢复标记并丢弃未保存草稿，保留已保存资料、头像文件和全部本机作息记录；同一账号再次登录会恢复其已保存资料。退出请求失败时明确提示未确认服务端退出，避免把本机清理当成服务端撤销成功。真机验收顺序为：主动登录 → 修改并保存资料 → 退出 → 再登录确认资料和作息记录仍在。

## 本地联调

1. 后端在本地 `.env` 配置对应 AppID 的 `WECHAT_APP_SECRET`，启动 MySQL 与 Rust 服务，默认端口 3000。密钥只留在后端。
2. 在前端 `.env` 填写 `API_BASE_URL`（示例默认本机 3000 端口），执行 `npm run check` 生成配置并检查类型后，再在开发者工具编译。本地调试可勾选“不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书”。
3. 微信开发者工具打开本小程序，进入「账户与云端」展开账户并主动登录。仅查看 `getApp().globalData.userId` 和 `getApp().globalData.identityStatus`，避免输出整个会话或凭证；成功时 ID 为 UUID 且状态为 `ready`。未开启自动云存时冷启动后再次主动登录确认 ID 稳定，切换微信用户确认 ID 不同。
4. 断开服务后编译，本地记录仍可使用，身份为空且状态 `idle`。主动点击账号登录失败才进入 `error`；恢复服务后再主动重试。

真机调试需将前端 `.env` 中 `API_BASE_URL` 改为手机可访问的地址，后端需允许该地址连接。体验版/正式版填写同文件的 `API_RELEASE_BASE_URL`，使用已在微信后台配置的 HTTPS request 合法域名；未配置会报告错误。修改后重新生成配置并编译；完整流程见 [网络地址配置](api-environment.md)。

## 验证

- `npm run check:identity`：检查本模块 TypeScript。
- `npm run test:identity`：用微信 API 模拟验证登录、并发去重、错误处理、重试和环境地址保护；不代替真实微信联调。
- `npm run check`：全项目类型检查，包含页面、工具模块与 JS 导航栏组件；后续改动完成后必须检查该入口的结果。
- 主项目与模块共用 ES2016 标准库类型（支持 `Array.includes`）；纯类型使用 `import type`，避免微信编译器将接口当成运行时导入。导航栏 `show` 参数已补充布尔类型说明。
