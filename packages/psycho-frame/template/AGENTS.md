# AGENTS.md

本文件只放每次会话必须在场的常驻命令，每条 1–3 句并链接它的"家"。
文档分层与书写规则见 [docs/AGENTS.md](docs/AGENTS.md)；决策记录规则见
[decisions/README.md](decisions/README.md)；任务规则见 [tasks/README.md](tasks/README.md)。

## 开发顺序
先规划、再编码、再验证、再更新文档。任何非微小变更前，先读
[docs/architecture.md](docs/architecture.md) 与主题相关的 decisions/ 决策记录；微小改动的判定见
[docs/development.md](docs/development.md)，非平凡变更的计划走 [decisions/](decisions/README.md) 提案格式。

## 工作模式
工作模式真源在 [.psycho-frame.json](.psycho-frame.json) 的 `workMode`（`plan`、`confirmAmbiguous`、
`fleet`、`merge`、`destroy`、`audience`、`engineering`），语义与调整方式见 [docs/modes.md](docs/modes.md)。
开工前先 `psycho-frame mode` 读一次：`audience` 决定措辞与解释深度，`engineering=on` 时方案阶段
逐项过工程化清单，`destroy=on` 时 `verify` 拉满（须显式 `--base`）。对话中可直接要求调整，Agent 用
`psycho-frame mode set` 持久化，`mode reset` 恢复默认。

## 文档门禁
Multica 的知识正文和执行记录分别维护在 Docs 与 Issue。遇到 Docs 引用，用 `psycho-frame workflow knowledge read <path>` 加载正文；新文档、决策和 cookbook 走 [仓库工作流](docs/workflows.md)。
- 每个事实只有一个家（one home per fact），其余位置只放相对链接。
- 文档只写当前状态；变更史放 commit、Local reports 或 Multica Issue。
- 每次非平凡变更必须在同一提交中新增或更新 decisions/ 决策证据。Multica 的完整决策正文归 Docs，提交保留其链接及必要工程证据。
- 新增、移动、重命名文档后同步更新所属索引；提交前跑 `pnpm verify:docs`（先 pnpm install 安装依赖）。

## 任务与并行
开工前读 [仓库工作流](docs/workflows.md)。Local 用 `psycho-frame task start/check` 和
[任务卡](tasks/README.md)。Multica 从 Issue 与平台 checkout 开工，先在线校验。
两种模式共用 [submit-pr](docs/cookbook/submit-pr.md)。禁止 raw `--force` 推送。

## 验证
本地只跑与改动面匹配的最窄验证：先 `pnpm change-scope --base <ref>` 取改动面，再选覆盖该面的检查；
全量矩阵由 CI 拥有，`destroy=on` 时本地全量矩阵改为 `verify` 的硬门禁（[docs/modes.md](docs/modes.md)）。

## 凭据
凭据、access token、app secret 禁止写入 Git、报告或聊天摘要。
