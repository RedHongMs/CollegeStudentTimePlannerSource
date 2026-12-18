# 后端第三方组件

本项目原创源码按根目录[MIT许可证](../LICENSE)提供。依赖、基础镜像及附带内容保持各自许可证，项目MIT不替代这些条款。Cargo.lock固定Rust解析版本，Dockerfile/Compose记录镜像版本。

直接Rust依赖中，Axum、dotenvy、jsonwebtoken、Tokio使用MIT；AES/AES-GCM、Base64、Chrono、image、reqwest、rust_xlsxwriter、Serde/serde_json、SHA-2、SQLx、UUID、zeroize主要使用MIT或Apache-2.0双许可。测试依赖tower使用MIT。具体版本与完整许可证以锁定版本的上游发行包为准，不能仅凭此摘要判断所有传递依赖。

发布编译后的二进制或镜像时，应一并核对并保留所有直接/传递依赖的适用许可与版权声明。Rust运行时依赖中可能包含C/汇编实现及其他独立许可，依赖解析应以实际目标平台为准。此源码仓库不捆绑vendor目录。

Docker镜像包含Debian、MySQL、Vault、Caddy及其依赖，各自适用上游条款。尤其Vault 1.20使用Business Source License 1.1（含上游Additional Use Grant），不能把整套部署依赖称为全部MIT或全部OSI开源；提供托管服务或再分发镜像前应核对对应版本的使用限制。MySQL等组件也有自己的许可要求。

前端SheetJS、开发工具和公开调查数据来源另见[前端第三方说明](../CollegeStudentTimePlanner/THIRD_PARTY_NOTICES.md)。
