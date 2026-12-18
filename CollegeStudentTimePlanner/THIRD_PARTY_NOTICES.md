# 第三方依赖与数据来源

前端依赖通过 `package-lock.json` 固定版本及校验值。获取源码后运行 `npm ci` 安装，发布源码不包含 `node_modules`。

| 项目 | 用途 | 上游许可与来源 |
| --- | --- | --- |
| SheetJS Community Edition 0.20.3 | 本机解析 Excel；安装时从依赖复制小程序浏览器运行文件 | Apache-2.0；[SheetJS](https://sheetjs.com/)、[源码](https://git.sheetjs.com/sheetjs/sheetjs) |
| TypeScript | 编译和类型检查 | Apache-2.0；[TypeScript](https://github.com/microsoft/TypeScript) |
| miniprogram-api-typings | 微信 API 类型定义 | MIT；[微信类型定义](https://github.com/wechat-miniprogram/api-typings) |

安装或分发第三方运行文件时应保留上游版权和许可说明。`scripts/prepare-excel.cjs` 原样复制 SheetJS 浏览器文件，保留其版权头；完整许可证在安装依赖目录中。

`data/time-use-reference.ts` 是公开时间利用调查的汇总快照，包含原始指标和标记，不是个人作息数据。各来源、年龄/人群、年份、统计口径及活动映射见 `utils/time-use-reference.ts`，界面也提供来源链接。来源包括 Eurostat、国家统计局、OECD、英国 ONS、澳大利亚 ABS、德国 Destatis 和韩国统计厅。引用或再分发这些统计时应遵守各发布者的使用条款，保留归属并检查口径，项目源码的使用许可不自动替代上游数据条款。

公开可见的统计不代表所有来源都使用相同许可。本项目保留来源与口径，但未声称已替二次分发者核实所有地区和用途的授权；准备分发数据或修改后发布小程序时，应逐项核对上游条款。若某来源的再分发范围不明确，可先只保留来源链接并移除对应数据行，界面使用其余已有来源，不要把第三方数据改标为项目作者的原创数据。
