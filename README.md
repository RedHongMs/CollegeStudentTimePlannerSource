# 大学生时间管理微信小程序

本仓库统一管理微信小程序前端、Rust 后端和本地 Docker Compose 配置。

| 目录 / 文件 | 用途 |
| --- | --- |
| `CollegeStudentTimePlanner/` | 微信小程序 TypeScript 前端，使用微信开发者工具打开 |
| `CollegeStudentTimePlannerBackend/` | Rust 后端及本地 MySQL 配置，启动说明见该目录 README |
| `compose.yaml` | 根目录统一服务启动入口，提供业务 MySQL、密钥 MySQL、Vault 和 Rust 服务 |
| `localwork/` | 本地协作与工作记录，不纳入版本控制 |

## 启动本地数据库

首次配置时，将后端 `.env.example` 复制为同目录 `.env`，为业务库和密钥库分别设置应用与 root 密码，共四个不同的随机值。已配置的本地环境继续使用原 `.env`。

首次先从后端目录运行 `.\scripts\Initialize-Auth.ps1` 生成独立会话签名密钥，不显示秘密且保留已有值；随后在仓库根目录执行：

```powershell
docker compose up -d --wait mysql
docker compose ps
```

MySQL 默认绑定 `127.0.0.1:3306`，数据保存在 Docker 命名卷。后端启动时创建微信身份映射表；时间记录等业务数据仍使用小程序本地缓存，双库加密存储基础已实现，取数接口仍返回 501；未开放业务上传或云端同步。

## 微信用户身份

在后端本地 .env 配置 WECHAT_APP_ID 和 WECHAT_APP_SECRET。会话采用一小时 HS256 JWT 与数据库撤销，登录返回 accessToken，验证 /api/auth/me，退出 /api/auth/logout；详见 [会话鉴权](CollegeStudentTimePlannerBackend/docs/session-auth.md)。完整服务首次启动前需先初始化独立签名密钥，再从后端目录运行 `.\scripts\Initialize-KeyStorage.ps1` 初始化并解封持久化 Vault，再执行 `docker compose up -d --build --wait`。Vault 重启后再次运行该脚本解封，保留原密钥和全部数据卷。本机身份接口监听 127.0.0.1:3000；配置项、接口和测试说明见 [后端说明](CollegeStudentTimePlannerBackend/README.md)。

## 版本管理

使用根目录一个 Git 仓库统一跟踪前后端源码，默认分支为 `main`。前后端子目录均属于根仓库，不再包含独立 `.git`。

原前端提交作为迁移提交的父提交保留，历史提交中的路径仍为迁移前路径；当前版本使用前后端目录前缀。两个原子仓库的完整 Git 元数据保存在本机 `localwork/git-backup-*/` 中。

`localwork/`、密码文件、依赖目录、编译产物和 IDE 私有配置均被忽略；前端 `package-lock.json` 和公共项目配置保留跟踪。根仓库暂未配置远程地址，后续按用户指定设置。

## 2026-11-18 会话鉴权实施完成

此节替代前文“会话未实现”的历史描述。已采用 jsonwebtoken 12 签发一小时 HS256 Bearer，以业务 MySQL 会话表支持当前会话退出撤销；登录返回 userId/accessToken/tokenType/expiresIn，GET /api/auth/me 验证主体，POST /api/auth/logout 撤销当前会话。独立签名密钥初始化见后端 scripts/Initialize-Auth.ps1，详细契约见 [会话鉴权](CollegeStudentTimePlannerBackend/docs/session-auth.md)。后端 15 项测试含真实 MySQL 与 Vault 全通过；前端报告 44 项测试通过，令牌仅内存保存。

运行容器已更新且健康，实际缺失/伪造 Bearer 返回 401 AUTH_REQUIRED，取数仍 501。真实微信成功仍待本地 AppSecret；鉴权不自动开启事件上传、资料上传或同步，作息记录继续按账号本地保存。本轮源码由前后端分别提交，提交号见 git log；尚未推送。
