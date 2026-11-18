# 大学生时间管理后端

当前 Rust 项目处于初始化阶段，Docker Compose 提供本地 MySQL 8.4 开发环境。

项目总目录 `E:\wechat` 已提供根级 `compose.yaml`，引用本目录的 Compose 配置。可以从总目录统一启动：

```powershell
Set-Location E:\wechat
docker compose up -d --wait mysql
docker compose ps
```

根级入口沿用 `college-student-time-planner` 项目名，复用现有容器和数据卷，数据库密码仍从本目录 `.env` 读取。从本目录执行以下命令也管理同一套服务。

## 启动数据库

首次配置：复制 `.env.example` 为 `.env`，为数据库用户和 root 分别设置不同的随机密码。`.env` 已加入 Git 忽略规则。

```powershell
Copy-Item .env.example .env
# 编辑 .env 中的密码后启动
docker compose up -d --wait mysql
docker compose ps
```

本机连接地址为 `127.0.0.1:3306`，默认数据库和用户名均为 `time_planner`，密码见本地 `.env`。如端口被占用，可修改 `.env` 中的 `MYSQL_PORT`。

```powershell
# 查看日志
docker compose logs --tail 100 mysql
# 使用业务用户交互登录，按提示输入 .env 中的 MYSQL_PASSWORD
docker compose exec mysql mysql -u time_planner -p time_planner
# 停止容器，保留数据库数据
docker compose down
```

数据保存在 Docker 命名卷中。已有数据卷的账户密码不会随 `.env` 修改而自动更新，需要在 MySQL 内修改并同步 `.env`。

当前只创建空数据库，不创建业务表。业务数据仍按已确认要求保存在小程序本地缓存；后端接口与 MySQL 的具体业务职责待后续模块确定。

## 版本管理

前后端现由 `E:\wechat` 根目录的一个 Git 仓库统一管理，默认分支为 `main`。本目录不再使用独立 `.git`；原 Git 元数据已备份至根目录被忽略的 `localwork/git-backup-*/`，原前端提交历史保留在根仓库中。数据库密码、编译产物和 IDE 本地文件不纳入当前版本。
