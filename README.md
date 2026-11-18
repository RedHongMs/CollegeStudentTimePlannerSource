# 大学生时间管理微信小程序

本仓库统一管理微信小程序前端、Rust 后端和本地 Docker Compose 配置。

| 目录 / 文件 | 用途 |
| --- | --- |
| `CollegeStudentTimePlanner/` | 微信小程序 TypeScript 前端，使用微信开发者工具打开 |
| `CollegeStudentTimePlannerBackend/` | Rust 后端及本地 MySQL 配置，启动说明见该目录 README |
| `compose.yaml` | 根目录统一服务启动入口，当前提供 MySQL |
| `localwork/` | 本地协作与工作记录，不纳入版本控制 |

## 启动本地数据库

首次配置时，将后端 `.env.example` 复制为同目录 `.env`，设置两个不同的随机密码。已配置的本地环境继续使用原 `.env`。

在仓库根目录执行：

```powershell
docker compose up -d --wait mysql
docker compose ps
```

MySQL 默认绑定 `127.0.0.1:3306`，数据保存在 Docker 命名卷。当前未创建业务表；小程序业务数据仍使用本地缓存，云端同步范围待确认。

## 版本管理

使用根目录一个 Git 仓库统一跟踪前后端源码，默认分支为 `main`。前后端子目录均属于根仓库，不再包含独立 `.git`。

原前端提交作为迁移提交的父提交保留，历史提交中的路径仍为迁移前路径；当前版本使用前后端目录前缀。两个原子仓库的完整 Git 元数据保存在本机 `localwork/git-backup-*/` 中。

`localwork/`、密码文件、依赖目录、编译产物和 IDE 私有配置均被忽略；前端 `package-lock.json` 和公共项目配置保留跟踪。根仓库暂未配置远程地址，后续按用户指定设置。
