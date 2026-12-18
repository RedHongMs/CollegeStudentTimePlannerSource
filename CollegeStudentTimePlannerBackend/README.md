# 大学生时间管理后端

Rust 2024 / Axum / SQLx 服务，配套微信小程序使用。基础记录可离线运行；登录后可分别选择私人云备份、群体统计贡献、Excel 导出和 AI 分析。

## 开发环境

需要 Rust stable（支持 edition 2024）及平台链接器，或 Docker Engine 与 Compose v2；首次初始化脚本使用 PowerShell 7。Linux 云部署还提供 Python 3 标准库脚本。

首次在本目录复制 `.env.example` 为 `.env`，填写四个互不相同的随机数据库密码。微信登录填写你自己的 `WECHAT_APP_ID` / `WECHAT_APP_SECRET`；AI 可选填写 `AI_ANALYSIS_URL` / `AI_ANALYSIS_MODEL` / `AI_ANALYSIS_API_KEY`。已存在的 `.env` 保留，不覆盖。

```powershell
Copy-Item .env.example .env  # 仅首次，随后编辑配置
./scripts/Initialize-Auth.ps1
./scripts/Initialize-KeyStorage.ps1
docker compose up -d --build --wait
docker compose ps
Invoke-RestMethod http://127.0.0.1:3000/health
```

初始化脚本生成独立会话签名密钥和持久化 Vault 受限令牌。Vault 重启后用同一脚本及原恢复材料解封，不重新初始化密钥。`.secrets/vault-init.json` 是高权限恢复材料，需妥善保管并独立安全备份。

根目录 Compose 引用本目录配置，两处管理相同项目和命名卷。停止服务使用 `docker compose down`，保留数据时不加 `-v`。业务库默认只绑定回环地址；密钥库和 Vault 不发布宿主机端口。详见 [加密存储](docs/encrypted-storage.md)、[网络配置](docs/network-configuration.md) 和 [Linux HTTPS 部署](docs/ubuntu-deployment.md)。

## 接口与功能

| 接口 | 用途 |
| --- | --- |
| `GET /health` | HTTP 健康检查 |
| `POST /api/auth/wechat/login` | 微信临时 code 换取一小时 Bearer 会话 |
| `GET /api/auth/me`、`POST /api/auth/logout` | 验证、撤销当前会话 |
| `GET /api/privacy/notices` | 获取各独立用途的当前说明 |
| `/api/cloud-storage`、`/consent`、`/snapshot` | 授权后加密整包备份、恢复、冲突保护、暂停和删除 |
| `/api/profile`、`/api/profile/avatar` | 兼容旧版私人资料及头像接口 |
| `/api/appearance` | 兼容旧版外观参数接口 |
| `/api/routine-sync` | 独立授权的去标识群体统计 |
| `POST /api/routine-analysis` | 单次授权的分类、规律与参照分析 |
| `POST /api/events/export` | 单次授权后内存生成 Excel |
| `GET /api/data/{recordId}` | 保留接口，固定501，不支持任意记录读取 |

生产私人接口要求HTTPS及会话，HTTP开发联调另有`-dev`路由。仅登录不会上传本机数据。云备份使用逐快照AES-256-GCM随机密钥、独立密钥库与Vault包装，是授权服务器可解密的托管加密，不是端到端加密。

- [统一云备份](docs/cloud-storage.md)：原作息、资料与图片、外观和对比偏好；默认关闭，单独批准；整包16MiB、头像1MiB、背景5MiB。
- [AI分析](docs/routine-analysis.md)：近七个完整北京时间日的13类摘要及本机规律，结合选中调查与达标样本量群体，逐次确认后发送第三方模型；服务端不保存输入与报告。
- [资料](docs/profile.md)、[外观](docs/appearance.md)、[会话](docs/session-auth.md)、[事件格式](docs/event-data-format.md)及[隐私设计](docs/privacy-design.md)。

## 验证

```sh
cargo fmt --all -- --check
cargo test --locked
cargo build --locked --release
```

普通测试无需真实数据库或模型；明确标记`ignore`的集成测试需隔离MySQL/Vault或本地配置，运行条件见各测试说明。双库/Vault存储验证可执行`./scripts/Test-KeyStorage.ps1`。Windows使用GNU工具链时也可执行`cargo +stable-x86_64-pc-windows-gnu test --locked`，需安装匹配链接器。

源码保留Cargo.lock、数据库迁移、Schema、合成测试样本、基础设施模板和初始化脚本。`.env`、`.secrets/`、本地草稿、编译结果、数据库和Vault恢复材料不进入分发。源代码仓库不包含任何现成服务凭据，复制后须配置自己的环境。
