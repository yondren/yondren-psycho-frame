# Agent Note: Multica 项目知识与执行工作流

Status: implemented

## Problem

仓库切换到平台工作流后，如果仍把持续演进的知识、执行报告和任务状态当作 Git 工作卡维护，Agent 的上下文会分散，成员需要在两个入口追踪文档。

## Decision

知识正文进入指定 Multica Docs 文件夹，执行报告和状态进入 Issue。迁移通过候选清单、源提交摘要、目标绑定、正文回读和重复执行核对。原 Git 路径保留 Docs 引用、必要标题及门禁字段，供离线检查和原链接定位。新文档直接创建 Docs，Agent 指令及技能入口通过 CLI 加载完整内容。仓库保存必要的构建资料和 PR 决策证据。历史原文可由 Git 取回。常驻指令和文档标准包含新增知识入口，因此相应字数预算显式提高。

## Alternatives considered

**持续在 Git 与 Docs 复制全文。** 两处编辑会使事实归属和 Agent 上下文产生冲突。

**删除所有仓库 Markdown。** 会影响 Agent 自动发现、离线门禁及文档构建。

## Consequences

[仓库工作流](../../../docs/workflows.md) 规定迁移、读取、后续创建及验收。在线 Docs 正文由平台版本控制，Git 门禁验证工程记录和本地引用。开工与预设提示词按仓库模式解释，毁灭门禁不要求 Multica 任务创建本地任务卡；cookbook 的五问、知识索引和验收采用对应模式的真实入口。Multica 下的 `cookbook new` 退出 1 并提示 Docs 创建命令，帮助和包 README 同步说明。CI 帮助按 Local 基线和 Multica 事件区分；mode 的非法值维持已有退出码 1，未知键和语法错误为 2。Docs 文件夹为显式目标，私有 Markdown 迁移由项目维护者选定范围。
