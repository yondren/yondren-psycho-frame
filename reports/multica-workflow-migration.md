# 双模式试点与旧项目验证

## 平台 checkout

从 TRIT-7 调用平台 checkout，目标 GitHub 仓库为 `yondren/yondren-psycho-frame`。
基线为 `main` 的 `a49581f47acb41efd07453645be5398ef3c2b20f`，平台分配
`agent/mika/3fb38ec23ca0`。在线 `doctor` 核对 TRIT-7 和项目已有的 GitHub 仓库资源。
按 [submit-pr](../docs/cookbook/submit-pr.md) 交付。GitHub 当前 head 的检查与 PR 回链记录在 TRIT-7。
本次切换的约定见 [决策记录](../decisions/implemented/feature/2026-12-08-multica-workflow.md)。

## 旧版与 CI 验证

`workflow.test.mjs` 支持把 `PF_LEGACY_PACKAGE` 指向 npm 发布包解压后的 `package/`。
样例从 0.6.0 的 init 开始，经过 task start、task check、destroy 严检和原 CI 门禁。
断言重复预览前后已跟踪文件逐字节一致，索引、Git 配置、引用和模拟平台资源一致。
迁移测试覆盖定制手册保留、未完成任务交接、错误目标、资源写入响应丢失后恢复、重复应用和回滚。
GitHub 事件夹具验证切换 PR 的双标识、标题错误、事件 head 错误及基线 push 的 trailer。

另一份临时消费者使用发布包和试点仓库基线，在线复用项目的 GitHub 资源
`124d2d4a-752c-4571-b8ad-ce53c038aa66`。计划 `40de45aaebf8cd2969cc018120e97a24b83b15e99ae4cfc37937a9a6664b0690`
的两次预览一致。34 个跟踪文件的 SHA-256、Git 索引和配置的 SHA-256、引用及真实资源列表在预览前后相同。
应用完成后，重复应用返回 `unchanged`。在线检查读回同一资源，回滚恢复原快照。
