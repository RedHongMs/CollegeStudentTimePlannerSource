# 大学生时间管理后端

Rust / Axum / SQLx 后端，提供微信身份映射及加密存储基础。Docker Compose 管理后端、业务 MySQL、独立密钥 MySQL 和持久化 Vault Transit。小程序仍默认本地使用，尚未开放业务上传、同步或明文读取。

## 本地启动

首次配置时复制 `.env.example` 为 `.env`，分别设置业务库与密钥库的应用密码、root 密码，共四个不同的随机值。已有环境保留原 `.env`，仅补缺失字段；修改文件不会自动修改已有 MySQL 账户密码。

在本目录执行：

```powershell
# 仅首次且没有 .env 时复制，随后编辑密码
Copy-Item .env.example .env
# 初始化独立会话签名密钥，保留已有合法值且不显示秘密
.\scripts\Initialize-Auth.ps1
# 初始化持久化 Vault、受限应用令牌与本地解封材料
.\scripts\Initialize-KeyStorage.ps1
docker compose up -d --build --wait
docker compose ps
Invoke-RestMethod http://127.0.0.1:3000/health
```

Vault 重启后会重新密封，需再运行 `Initialize-KeyStorage.ps1` 解封；脚本保留原主密钥。`.secrets/vault-init.json` 包含高权限恢复材料，当前仅为单人本地开发便利而保存于同机文件，必须保护并另行安全备份。它不是生产级独立托管。部署限制、令牌过期处理和验证命令见 [加密存储说明](docs/encrypted-storage.md)。

根目录 `E:\wechat\compose.yaml` 引用本目录配置，两处命令管理同一 `college-student-time-planner` 项目及命名卷。首次初始化脚本从后端目录运行，之后也可在根目录执行 Compose。

后端默认绑定 `127.0.0.1:3000`；业务 MySQL 绑定 `127.0.0.1:3306`，默认库和应用用户名均为 `time_planner`。密钥库与 Vault 不发布宿主机端口。所有持久化数据都在命名卷中，停止使用 `docker compose down`，不要加 `-v` 删除卷。容器持久化不能替代备份。

## 接口

在后端 `.env` 配置 `WECHAT_APP_ID` 和 `WECHAT_APP_SECRET` 后重建后端。AppSecret 仅保存在本地，不发送到 chat 或源码。

| 接口 | 当前行为 |
| --- | --- |
| `GET /health` | `200 {"status":"ok"}`，仅表示 HTTP 服务可用 |
| `POST /api/auth/wechat/login` | 接收 `{"code":"wx.login 临时凭证"}`，返回 `{userId,accessToken,tokenType:"Bearer",expiresIn:3600}` |
| `GET /api/auth/me` | 验证 Bearer，返回 `{"userId":"UUID"}`；失效返回 `401 AUTH_REQUIRED` |
| `POST /api/auth/logout` | 验证并撤销当前会话，返回 204 |
| `GET /api/data/{recordId}` | 固定 `501 DATA_API_NOT_ENABLED`，不返回数据或密钥 |

登录映射由 MySQL 持久化，同一 AppID / OpenID 返回同一 UUID；未配置 AppSecret 时返回 `503 WECHAT_NOT_CONFIGURED`。会话使用 jsonwebtoken 签发一小时 HS256 JWT，并由 MySQL 支持撤销；userId 只是标识，不能拿它授权读取数据。详见 [微信身份接口说明](docs/wechat-identity.md) 与 [会话鉴权](docs/session-auth.md)。

存储库已实现 AES-256-GCM、逐记录随机密钥、Vault 包装和双库存取。读取按需在内存解密，返回缓冲区释放时尽力清理；读取不会删除源密文。该库尚未接入业务 HTTP；前端本地记录未上传或迁移。

## 验证

Docker 构建运行不依赖外部服务的测试；服务启动时运行 SQL 迁移。初始化服务后，在本目录运行包含真实双库和 Vault 的集成测试：

```powershell
.\scripts\Test-KeyStorage.ps1
```

重启恢复演练及限制见 [加密存储说明](docs/encrypted-storage.md)。Windows 当前缺少 MSVC `link.exe`，因此编译与测试使用 Docker。安装平台链接器后可使用 Rust 本地工具链；宿主机默认不直接访问私有密钥网络。

## 设计与后续工作

[事件数据格式 v1](docs/event-data-format.md) 和 [JSON Schema](schemas/event-v1.schema.json) 统一手填起止与按钮计时的实际事件字段、跨夜时间和统计口径。前端记录页及本地保存已实现；Rust 内部类型/语义校验与共享样本已通过测试，云端事件接口尚未开放。

[隐私设计](docs/privacy-design.md) 区分已实现的云端托管存储基础与尚待设计的设备持钥、恢复及同步。会话鉴权已实现；用户上传同意、本地密钥包装、轮换自动化、备份恢复和 AI 流程均未完成。

前后端由 `E:\wechat` 根 Git 仓库统一管理。原 Git 元数据在忽略的 `localwork/git-backup-*/` 中；`.env`、`.secrets/`、编译产物和本地协作记录不提交。尚未配置远程或推送。
