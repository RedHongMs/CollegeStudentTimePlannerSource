# 账户资料同步

所有操作通过 HTTPS 和现有 Bearer 会话，账号取自会话，不接受 userId。响应禁止缓存。字段均由用户主动填写，资料和头像保存到业务 MySQL 的 `user_profiles`，仅本账号可读，无公开头像地址，不发给 AI 或群体统计。前端在用户明确点击云端保存时发送，本地离线编辑和旧资料不自动上传。

`GET /api/profile`：不存在返回 `{"profile":null}`，存在返回：

```json
{"profile":{"nickname":"学生","gender":"private","birthday":null,"bio":"","hasAvatar":false}}
```

`PUT /api/profile` 正文为 `{nickname,gender,birthday,bio}`，返回同上。昵称和简介 trim 后按 Unicode 字符计数，分别最多20和30；可空字符串。gender 为 `male / female / private`。birthday 为严格 `YYYY-MM-DD` 或 null，1900-01-01 至当前北京时间日期。未知字段、超长、非法枚举和日期返回400 `INVALID_PROFILE`；正文最多4096字节。文本 PUT 不更改头像。历史超过30字的简介继续原样读取，不静默截断；再次保存时按新上限校验。

`DELETE /api/profile`：删除账号云端资料及头像，幂等204。不注销会话，不改变本机记录或外观。

头像单独操作：

- `PUT /api/profile/avatar`：原始 PNG/JPEG 二进制，Content-Type 严格为 image/png 或 image/jpeg，最多1MiB；不接受 multipart、Base64、URL或本机文件路径。完整解码验证，宽高各不超过2048，解码内存上限32MiB；保留宽高比缩到512×512以内，并重新编码PNG去除原始元数据。返回最新 `{profile:...}`。没有文本资料时创建空资料，性别private。
- `GET /api/profile/avatar`：同样需Bearer鉴权，返回 image/png 字节及 `X-Content-Type-Options: nosniff`；不存在404 `AVATAR_NOT_FOUND`。前端用带认证的下载/arraybuffer请求取得图片，持久化到本机后显示，不把该地址当无鉴权 image src。
- `DELETE /api/profile/avatar`：幂等204，只删除云端头像，保留文字资料。

非法图片400 `INVALID_AVATAR`，过大413 `AVATAR_TOO_LARGE`，图像处理繁忙429 `PROFILE_BUSY`，数据库故障503 `PROFILE_UNAVAILABLE`；未登录401，明确HTTP请求426。运行环境只暴露可信网关，由其覆盖 X-Forwarded-Proto。单进程限制同时解码两个头像。

资料和头像为独立请求，前端分别判断结果；一项失败不能提示全部成功。恢复时先下载并持久化头像再替换本地引用，失败保留原本机资料。清空本机与删除云端是独立操作；恢复及删除云端均由用户主动触发。更换头像时图片解析失败不覆盖原头像。前端上传前可压缩过大的相机图片。

迁移：`202612180002_profile.sql`。资料属于账号私有内容，数据库受限账号读写，未使用作息记录的双库/Vault加密存储；本接口也不开放原始作息数据路由。

测试包含字段和日期、图片内容/尺寸/MIME、全部路由鉴权/HTTPS。隔离MySQL设置 TEST_PROFILE_MYSQL_URL 后运行 `cargo test --locked --bin CollegeStudentTimePlannerBackend profile_avatar_roundtrip_isolation_and_independent_updates -- --ignored`，验证文本与头像独立更新、受限下载、大小限制、跨账号隔离及删除。
