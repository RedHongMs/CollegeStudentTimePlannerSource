# 云端外观设置

使用现有微信 Bearer 会话，通过 HTTPS 请求 `/api/appearance`。每个账号保存一份设置，服务端从会话取账号，不接受客户端指定用户。所有响应 `Cache-Control: no-store`。云端仅发布可信 Caddy 入口，由网关覆盖 `X-Forwarded-Proto`；明确的 HTTP 请求返回 426。

- `GET`：返回 `{"settings":null}` 或 `{"settings":{...}}`，不会创建默认设置。
- `PUT`：整个替换当前账号设置，返回 `{"settings":{...}}`。
- `DELETE`：删除当前账号设置，幂等返回 204，不更改本机外观。

PUT 正文（最多 4096 字节）：

```json
{"schemaVersion":1,"theme":"midnight","background":"image","brightness":50,"transparency":0,"blur":0,"uiTransparency":0,"uiBlur":18}
```

`theme` 支持 `default / sage / sand / mist / charcoal / midnight / forest`。`background` 为 `theme` 或 `image`；`brightness`、`transparency` 为 0–100 整数；`blur` 为 0–30 整数，单位 px，前端默认 0。uiTransparency 为 0–100 整数，默认 0，仅控制已有毛玻璃容器透明度，不改变文字、普通控件及无图片时的实体主题。旧请求及旧云端记录缺少此字段时返回 0。uiBlur 为 0–30px 整数，仅控制已有毛玻璃容器模糊度，默认和旧数据缺省为18；与背景 blur 分开保存。其余字段全部必填；未知字段、版本、主题、非整数和越界参数返回 400 `INVALID_APPEARANCE`，不会替换已有设置。未登录返回 401 `AUTH_REQUIRED`；数据库暂不可用返回 503 `APPEARANCE_UNAVAILABLE`。

只保存预设 ID 和显示参数，不保存图片文件、URL、本机路径、账号资料或作息。新增主题需要同步更新服务端验证列表。图片模式的恢复由前端复用本机图片，缺图时回退跟随主题并提示。前端采用手动保存、恢复与删除，不在登录或切换主题时自动上传或覆盖本地设置；保存时说明发送范围。

迁移 `202612180001_appearance.sql` 新增按账号唯一的 `user_appearance` 表，账号删除时级联清理；进程启动自动执行迁移。并发 PUT 按最后完成的写入覆盖。

测试：`cargo test --locked --bin CollegeStudentTimePlannerBackend`；隔离 MySQL 下设置 `TEST_APPEARANCE_MYSQL_URL` 后运行 `cargo test --locked --bin CollegeStudentTimePlannerBackend persists_replaces_isolates_and_deletes_settings -- --ignored`，覆盖读写、覆盖、非法输入不改已有值、账号隔离、幂等删除。
