# 大学生时间管理微信小程序

微信小程序与Rust后端的单仓库源码。基础记录、计时与统计可在未登录和断网时使用；云端功能按用途分别授权。

## 功能

- 手填与按钮计时、13类作息、跨夜与按天回看、累计记录和月历。
- 昵称、简介、头像、主题及自定义背景，本机保存。
- JSON记录备份/恢复、Excel导入/导出及选择与去重。
- 公开调查和小程序群体对比；群体贡献独立授权。
- 用户批准后的加密整包云备份，支持恢复、版本冲突保护、暂停保留和删除。
- AI结合近七日分类统计、本机规律摘要、所选调查及群体参照生成分节分析，每次发送前确认。

## 目录

| 路径 | 内容 |
| --- | --- |
| `CollegeStudentTimePlanner/` | TypeScript微信小程序、组件、本机算法和测试 |
| `CollegeStudentTimePlannerBackend/` | Rust/Axum API、迁移、Schema、初始化脚本和部署模板 |
| `compose.yaml` | 引用后端配置的根目录Compose入口 |

## 小程序启动

需要Node.js 20.12以上及微信开发者工具。使用自己的微信小程序AppID；开发本机记录可先使用工具支持的测试环境。

```sh
cd CollegeStudentTimePlanner
npm ci
npm run check
npm test
```

首次安装从`.env.example`创建本地前端`.env`，仅配置公开API地址；自动生成的API配置及Excel运行库不随源码提交。微信开发者工具打开前端目录，按[前端说明](CollegeStudentTimePlanner/README.md)完成项目配置及编译。基础本机功能不要求先启动后端。

## 后端启动

需要Docker Engine/Compose v2及PowerShell 7，或Rust stable和本机链接器。先在后端目录复制`.env.example`为`.env`，填写自己的数据库随机密码和所需微信/模型配置，再执行：

```powershell
cd CollegeStudentTimePlannerBackend
./scripts/Initialize-Auth.ps1
./scripts/Initialize-KeyStorage.ps1
docker compose up -d --build --wait
Invoke-RestMethod http://127.0.0.1:3000/health
```

详细步骤见[后端说明](CollegeStudentTimePlannerBackend/README.md)；Linux HTTPS部署见[部署文档](CollegeStudentTimePlannerBackend/docs/ubuntu-deployment.md)。Vault重启后使用原恢复材料解封；保留数据时不删除Compose持久卷。体验与正式小程序需自己的HTTPS域名及微信合法域名配置。

## 数据与分发

仓库只分发源码、锁文件、迁移、配置示例和合成样本；不包含`.env`、令牌、Vault恢复材料、数据库、用户记录、个人图片、IDE配置、依赖目录或构建产物。首次运行配置自己的服务，不依赖维护者现有部署。密码与AppSecret只放后端配置，不能放入小程序。

云备份是服务端可解密的托管加密；旧版资料/外观副本和群体贡献有各自管理范围。AI服务端不保存分析输入或结果。具体范围见[云备份契约](CollegeStudentTimePlannerBackend/docs/cloud-storage.md)、[AI分析契约](CollegeStudentTimePlannerBackend/docs/routine-analysis.md)及[隐私设计](CollegeStudentTimePlannerBackend/docs/privacy-design.md)。

前端第三方调查与Excel依赖保留各自来源和许可说明。本项目原创源码采用[MIT许可证](LICENSE)，可商用与修改，分发时保留版权及许可声明；第三方依赖、调查数据与镜像仍适用各自条款。详见[开源范围与注意事项](OPEN_SOURCE.md)。

[分发检查说明](DISTRIBUTION.md)列出可重建验证与打包范围。前后端使用根目录同一个Git仓库，分支为`main`。

安全漏洞的私密反馈方式、支持范围及部署注意事项见[安全策略](SECURITY.md)。
