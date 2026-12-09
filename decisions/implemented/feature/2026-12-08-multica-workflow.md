# Agent Note: 双模式仓库工作流

Status: implemented

## Problem

Psycho Frame 0.6.0 以任务卡和本地 worktree 同时定义开工与审查。Multica 的 Issue 和平台 checkout 已承担对应职责。

## Decision

新增独立的 [仓库工作流](../../../docs/workflows.md) 配置。旧项目按 local 解析，Multica 使用在线只读校验确认目标，GitHub CI 按事件 SHA 离线核对提交和内容。切换时验证两种任务标识。迁移采用旧版模板对照、显式计划、逐文件快照和资源读回。并行操作由仓库锁约束，恢复只补齐尚未完成的动作。

框架仓库以 TRIT-7 发起切换，在平台分配的 checkout 交付。将候选包标为 0.7.0-rc.0，以便和已发布的 0.6.0 产物区别。试点通过后另行发布。切换后的任务由目标项目 Issue 管理，旧任务卡保留交接与历史记录。

## Alternatives considered

**双录入**会让任务状态随时间分叉。

**在 CI 查 Multica**需要为 GitHub PR 提供平台凭据，也破坏 fork PR 的离线验证。

## Consequences

配置变更、旧任务交接和依赖锁更新都进入评审。维护者可恢复未完成操作并保留后续人工改动。GitHub 当前 head 的检查与 Multica PR 关联各自提供验收证据。
