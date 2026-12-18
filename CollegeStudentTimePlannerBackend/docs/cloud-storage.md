# 统一自动云备份

新用途 `cloud_storage`、说明版本 `2026-12-18`，通过 `/api/privacy/notices` 获取。所有接口使用现有 Bearer 会话及 HTTPS；只按已验证账号读写。默认关闭，旧分类汇总授权不自动扩展，登录也不自动授权。AI发送、群体贡献仍为独立用途。

## 状态与授权

`GET /api/cloud-storage` 返回：

```json
{"enabled":false,"grantId":null,"revision":0,"hasSnapshot":false,"lastSyncedAt":null,"eventCount":0,"snapshotBytes":0,"lastWriteId":null,"legacyProfile":false,"legacyAppearance":false,"pendingCleanup":false}
```

`PUT /api/cloud-storage/consent` 正文 `{ "purpose":"cloud_storage", "version":"2026-12-18", "accepted":true }`，返回上述状态。当前授权有效时重复调用幂等；重新开启产生新 grantId，保留云端数据及版本。

`DELETE /api/cloud-storage/consent` 暂停，返回204，保留备份；立即使旧 grantId 无效。暂停和写入使用同一账号行锁，因此暂停返回后旧授权不能继续写入。

## 快照

`GET /api/cloud-storage/snapshot` 返回 `{revision,snapshot:null|Snapshot}`，允许暂停后主动恢复。

`PUT /api/cloud-storage/snapshot` 正文 `{grantId,baseRevision,writeId,snapshot}`，成功返回状态。writeId 为 UUIDv4，每次新快照使用新值。同一次网络重试必须冻结同一份内容并复用 writeId；服务端使用内容摘要区分相同重试和错误复用。同 writeId/同内容重试不增加版本；授权被撤回后重试仍被拒绝。baseRevision 与当前版本不一致返回409，不覆盖。

Snapshot 形状：

```json
{
  "schemaVersion":1,
  "events":[],
  "profile":{"nickname":"","gender":"private","birthday":null,"bio":"","avatar":null},
  "appearance":{"schemaVersion":1,"theme":"default","background":"theme","brightness":50,"transparency":0,"blur":0,"uiTransparency":0,"uiBlur":18},
  "backgroundImage":null,
  "comparison":{"surveyEnabled":false,"groupEnabled":false,"selection":null}
}
```

events 为原始 ActivityEvent 列表，包含标题、备注、时间及运行中计时，最多10000条，校验现有v1格式、ID唯一且最多一个运行中计时。profile 与当前资料字段一致，另带 avatar 图片；为了无损保留历史资料，备份 bio 允许200字，新编辑接口仍限30。appearance 是现有外观参数，无 imagePath。comparison.selection 为 null 或 `{country,age,surveyKey}`。

图片为 null 或 `{mimeType,dataBase64}`，支持 PNG/JPEG/WebP/GIF/BMP，标准 Base64，不带 data URI 前缀。头像最多1MiB，背景最多5MiB；保留原始文件字节，整包请求最多16MiB。备份图片仅检查类型标识、MIME和字节数，不作为公开图片服务分发或在服务端渲染；与头像单独上传接口的解码缩图流程不同。appearance.background=image 时必须提供背景图片。缺图、超限不能静默丢弃后仍提示全部同步成功。

只包含当前持久化功能数据，不收集凭证、账号标识字段、开发样例或额外AI历史。所有响应禁止缓存。快照请求按进程限并发1、60秒超时；繁忙返回429，客户端退避重试。

## 删除与旧版副本

`DELETE /api/cloud-storage/snapshot` 正文 `{baseRevision,includeLegacy?:boolean}`，返回状态。删除整包并暂停，版本递增；重复清空已暂停且无快照的账号不会继续递增。旧版本请求返回409。includeLegacy 默认false；明确为true时同时删除旧独立资料/头像及外观预设，不删除本机数据或群体贡献。

legacyProfile/legacyAppearance 表示旧独立接口仍有私有副本。前端可通过旧接口提供手动恢复，并在删除确认里列明范围，不能只因新快照为空就提示所有云端数据都为空。

pendingCleanup 表示还存在已失效但未清理完的密文或密钥登记。删除先暂停并解除快照指针，再清理密钥/密文；外部服务故障可能返回503，此时读取状态并按最新 revision 重试删除。即使 hasSnapshot=false，pendingCleanup=true 也不能宣称删除全部完成或禁用重试入口。保存已成功但旧副本清理失败仍返回成功，pendingCleanup=true，后续重试/保存/删除继续清理。

## 存储与恢复保证

业务库保存密文和快照指针，独立密钥库保存包装密钥，Vault Transit 包裹每快照随机密钥。授权服务端可解密，属于服务端托管加密备份，不是端到端加密。最多保存一份有效快照；旧副本正常在切换成功后清理。

先在内存加密和包装，再持久登记 record/key ID，之后写密钥、密文，最后原子切换指针和版本。登记独立于指针事务，取消和中断写入可以被后续清理发现。只有已解除指针且归属匹配的登记才可清理；先擦除密钥再删除失效密文，可重试处理部分写入。提交结果不确定时保留登记和密文，不猜测删除当前快照。

新设备/未知基线看到已有快照时，必须由用户选择恢复或明确覆盖，不能把刚读到的状态版本直接当作本机已同步。成功写入或主动恢复后才更新本设备已知版本。断网、超时、会话失效和版本冲突保留本机；恢复先验证整包并持久化图片，再替换本机引用，失败回滚。退出/换号停止旧账号队列。运行中计时恢复前检查本机状态冲突。

后端云端内存上限384MiB，快照正文上限16MiB与旧单记录1MiB独立。新增迁移 `202612180003_cloud_storage.sql`。原 `/api/data/{recordId}` 不因备份功能开放任意记录读取。

## 验证

普通 Rust 测试覆盖快照约束、授权/版本/幂等重试及路由鉴权。隔离的业务MySQL、密钥MySQL和Vault下运行忽略测试 `encrypted_snapshot_roundtrip_conflicts_pause_cleanup_and_legacy_deletion`，验证大于1MiB快照、加密还原、失败保留旧数据、旧副本清理、暂停/重开、跨账号隔离及部分删除失败重试。
