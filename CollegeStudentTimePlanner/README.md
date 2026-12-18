# 大学生时间管理小程序前端

微信小程序使用 TypeScript、Skyline 和自定义导航。此目录属于上一级统一 Git 仓库，后端位于相邻的 `CollegeStudentTimePlannerBackend/`。请获取整个仓库，前端测试会校验后端共享的记录格式样本。

## 从源码运行

安装 Node.js 20.12 或更新版本，以及微信开发者工具。在本目录执行：

```sh
npm ci
npm run check
npm test
```

首次安装会从 `.env.example` 创建本机 `.env`，并生成只含公开 API 地址的 `config/api-env.ts`，同时准备 SheetJS 的小程序运行文件。两份生成文件不需要从 Git 下载，不要在微信工具编译前跳过安装步骤。

修改本目录 `.env` 中的 `API_BASE_URL` 与 `API_RELEASE_BASE_URL` 后运行 `npm run check`。开发默认连接本机 `http://127.0.0.1:3000`；体验和正式版需填写自己部署的 HTTPS 地址并配置微信 request 合法域名。后端启动见 [后端 README](../CollegeStudentTimePlannerBackend/README.md)。详细配置见 [网络配置](docs/api-environment.md)。

用微信开发者工具导入本目录，使用自己的小程序 AppID；`project.config.json` 里的 AppID 是公开项目标识，不包含 AppSecret。对应 AppSecret 仅配置在自己的后端，不能填入前端。开发者工具启用 TypeScript 编译，项目使用 Skyline 渲染器。重新生成地址配置后，再在工具内编译。

## 功能入口

- 主页：圆形头像与资料展示、累计记录、按时长着色的月历。点击日期按天回看，账户设置通过文字入口进入。
- 记录时间：离线计时、补记、修改与删除，采用统一的 13 个活动类别。
- 分析：时长分布、记录总结、可折叠的公开调查/小程序群体对比、逐次确认的 AI 分析。
- 设置：主题与背景、账户及统一自动云存、JSON/Excel 导入导出、拓展分析中的公开调查与群体贡献管理。

基础记录不要求登录。账户、云端备份、Excel 服务端导出、群体贡献和 AI 分析各按页面说明使用后端能力；不会因为打开主页自动开启这些功能。开发样例与真实本机记录隔离。

## 验证与文档

`npm run check` 检查类型，`npm test` 执行全部离线回归；也可单独运行 `npm run test:analysis`、`npm run test:cloud` 等脚本。测试使用模拟微信接口与隔离数据，不调用真实模型或替用户开通云端备份。模拟测试不替代微信真机的选头像、文件选择、权限和安全区检查。

实现和接口说明见 [本机记录](docs/events.md)、[账户资料](docs/user-profile.md)、[导航与外观](docs/navigation-and-appearance.md)、[统一云存](docs/cloud-storage.md)、[AI 分析](docs/routine-analysis.md)。

Git 仅收录源码、公共调查汇总、测试、配置示例和依赖锁文件。本机 `.env`、生成地址、依赖、临时截图/测试输出及微信/IDE 私有配置均忽略；协作聊天和个人数据不属于分发源码。第三方依赖和公开调查数据的来源见 [第三方说明](THIRD_PARTY_NOTICES.md)。

项目原创源码采用根目录 [MIT 许可证](../LICENSE)，允许商用、修改和再分发，需保留版权及许可声明，按现状提供。第三方依赖、公开调查数据、微信名称与标识仍适用各自条款；源码许可不授予维护者生产服务的访问权或第三方素材权利。
