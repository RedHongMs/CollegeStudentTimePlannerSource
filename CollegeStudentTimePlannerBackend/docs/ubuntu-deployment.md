# Linux HTTPS 部署

本项目可在x86_64 Linux上用Docker Engine与Compose v2部署。基础服务为后端、业务MySQL、独立密钥MySQL、持久化Vault；可选Caddy只对外发布80/443。所有域名、微信配置和秘密使用部署目录自己的`.env`，仓库不附带可用凭据。

## 全新环境

准备独立部署目录、指向服务器的域名、Docker/Compose和Python 3。Compose需支持`!reset`。先确认现有端口和资源，构建使用的架构须匹配目标服务器。恢复材料和数据库使用持久卷；同机部署不消除主机管理员同时访问数据与密钥的风险，限制见[加密存储](encrypted-storage.md)。

从本仓库后端目录开始：

```sh
# 构建前先准备本地部署配置。只在.env不存在时复制；编辑时填写随机密码。
umask 077
test -e .env || cp .env.example .env
# 编辑.env，设置四个不同数据库密码、独立AUTH_SIGNING_KEY和CLOUD_API_HOST。
# AUTH_SIGNING_KEY使用至少32字节独立随机值；示例占位值不能用于运行。
# 微信和AI字段按所需功能填写，秘密不放入命令参数或前端配置。
sudo docker build -t college-student-time-planner-backend:latest .
sudo docker pull mysql:8.4
sudo docker pull hashicorp/vault:1.20
sudo docker pull caddy:2-alpine
export CLOUD_API_HOST=api.example.com
python3 scripts/initialize-cloud.py
sudo docker compose -f compose.yaml -f compose.cloud.yaml up -d --no-build --pull never --wait --wait-timeout 180
```

Python脚本在`.env`不存在时会从模板生成五个独立随机秘密；已有配置保持原值且域名必须一致。若希望完全自动生成，先不要复制模板，设置CLOUD_API_HOST后直接运行初始化脚本。脚本要求当前用户获准通过无密码sudo操作Docker；否则按自己环境调整执行方式。

初始化会创建`.secrets/vault-init.json`和受限应用令牌，前者600、目录700；仅令牌按容器组10001授予640读取权限。不得放宽恢复材料权限来解决应用读取失败。Vault重启后用同一脚本及匹配材料解封，不重新初始化或替换旧密钥。

Caddy根据`CLOUD_API_HOST`申请并续期证书，域名DNS、网络及80/443需持续可达；如已有反向代理，先检查并协调站点，避免覆盖其他服务。微信体验/正式版需配置HTTPS request合法域名并满足平台要求。基础计时不依赖公网服务。

## 验收

```sh
sudo docker compose -f compose.yaml -f compose.cloud.yaml ps
curl --fail https://api.example.com/health
# 应返回401，证明缺失会话被拒绝。
curl -i https://api.example.com/api/auth/me
```

检查Vault已解封、双库健康，外部TLS校验正常。`/health`只说明HTTP服务可用；实际微信登录需自己的AppID/AppSecret及用户新wx.login code。云备份默认关闭，真实上传由用户批准；AI分析另行逐次确认。

## 更新与恢复

先备份旧镜像、配置和匹配的数据/密钥版本，再构建已验证的新镜像。部署时沿用同一部署目录、Compose项目名、`.env`、密钥和持久卷，核对迁移后只更新目标服务。不要复制示例覆盖现有凭据，不执行`down -v`删除数据卷。

```sh
sudo docker compose -f compose.yaml -f compose.cloud.yaml up -d --no-build --no-deps --pull never --wait --wait-timeout 120 backend
```

迁移须同时保留业务库、密钥库、Vault存储及匹配恢复材料。仅备份业务库不能恢复密文。异机恢复、独立备份凭据及密钥轮换需专门演练，本仓库的初始化成功不代表这些流程已经验证。
