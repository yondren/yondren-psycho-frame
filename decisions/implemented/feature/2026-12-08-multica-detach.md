# Agent Note: 导入历史后移除消费者仓库骨架

Status: implemented

## Problem

0.7 双模式试点在仓库保留任务卡、知识引用和 CLI 依赖。以 Multica 为任务和知识来源的项目需要退出完整骨架，并能从私有备份还原。

## Decision

提供显式的 `workflow migrate --detach`。它将预览绑定到源内容、Git 引用和目标状态映射。清理前生成可携带归档，在目标项目及 Docs 文件夹按稳定源标识导入并回读。回滚保护迁移后新增与修改的文件。导入的任务使用未分派状态。pnpm 锁文件按缩进判断清理后的映射是否为空，以保留业务依赖。预览和清理前都检查保留的 Markdown 引用。

## Alternatives considered

**沿用双模式切换。** 会保留旧骨架依赖和多处工作入口。

**仅依赖 Git 回滚。** 未提交业务内容与操作进行中的目标映射仍需要独立备份。

## Consequences

现有双模式命令和离线 CLI 保持兼容。维护者通过[迁移手册](../../../docs/multica-detach.md)审查保留路径、独立门禁和历史记录，随后登记 Multica 项目上下文。候选包 0.8.0-rc.4 接受 Issue 正文末尾的 Multica `!file` 附件行，并通过下载核对文件名与 SHA-256。Docs 回读比较 Markdown 解析结果，接受普通文本实体和列表续行等价缩进，核对链接目标、列表结构和代码内容。CLI 内置 markdown-it 14.3.2，使用 npm 发布包的 `dist/markdown-it.js`，移除了 source map 引用，许可证随包分发。旧备份继续使用原计划 ID 和已创建的记录。
