# 源码分发与重建

仓库采用根目录一个Git仓库管理前后端。分发当前已提交源码可执行：

```sh
git archive --format=zip --output=../planner-source.zip HEAD
```

归档在仓库之外保存，避免把生成包作为源码再次提交。归档包含README、前后端源码、锁文件、配置示例、Schema、数据库迁移、基础设施模板及合成测试。依赖在安装时按锁文件恢复，前端公开API配置和Excel运行库由脚本生成。

本地协作日志、真实数据、图片、`.env`、`.secrets/`、Vault材料、密码、编译/测试产物及IDE配置不分发。`.env.example`只保留空值或占位符。不要通过放宽忽略规则补交生成配置；从示例和自己的环境重建。

## 干净环境验证

在不含原`.env`、依赖和构建产物的新目录解压源码，执行：

```sh
cd CollegeStudentTimePlanner
npm ci
npm run check
npm test
cd ../CollegeStudentTimePlannerBackend
cargo fmt --all -- --check
cargo test --locked
cargo build --locked --release
```

普通测试使用合成数据，无需微信秘密、真实模型或生产数据库。带ignore标记的集成测试需专门隔离的MySQL/Vault；不要把生产凭据添加到CI。首次部署遵循各目录README，保留数据卷和匹配恢复材料。

项目原创源码采用MIT，见根LICENSE。代码公开不自动发布小程序、部署服务或上传用户数据；第三方依赖、镜像和调查数据遵守各自条款，公开历史及配置注意事项见OPEN_SOURCE.md。

## 分发验证记录（2026-12-18）

后端从仅含分发文件的干净副本完成Linux发布构建及32项普通测试。前端从161项源码的隔离副本，以示例默认HTTP/空release配置完成prepare、类型检查及139项回归。依赖没有复制现有node_modules；SheetJS上游下载慢，单独下载并核对SHA512与锁文件一致后导入隔离npm缓存，再由npm ci --offline全新安装成功。首次联网安装仍需能访问锁文件指定的npm与SheetJS来源。
