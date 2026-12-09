# 工作模式

工作模式是每次会话的行为开关，真源在 [.psycho-frame.json](../.psycho-frame.json) 的 `workMode`：
五把纪律开关（`plan`、`confirmAmbiguous`、`fleet`、`merge`、`destroy`）加两条轴——沟通语域
`audience` 与工程化 `engineering`。取值封闭，非法值由 `pnpm verify:docs` 拦下；调整方式见文末。

## 纪律开关

- `plan=on`（默认）：改动文件前先给出实施计划，经用户确认后才动手；`off` 仍显式说明计划，但不等待
  确认（off 不等于不计划）。Multica 计划记在 Issue，已授权范围可实施，超出范围再确认。
- `confirmAmbiguous=true`（默认）：需求不明确（未确认的需求、歧义、缺失信息）必须先问，禁止自行
  假设；`false` 允许合理假设继续，假设须在计划或报告显式标注。
- `fleet=off`（默认）：`on` 时可独立切分的批量、检索、整理、提取、分类工作优先派发子代理并行，
  主线程保留架构决策与最终验收；派发包与收口见 [cookbook/fleet-mode.md](cookbook/fleet-mode.md)。
- `merge=ask`（默认）：Local 任务分支的本地合流，`auto` 直接合、`ask` 先问、`off` 不合流，都不含推送；
  触发、目标与失败语义见 [cookbook/merge.md](cookbook/merge.md)。Multica 使用平台 PR 评审与合并规则。
- `destroy=off`（默认）：`on` 时把门禁拉满，见下节。

## 毁灭模式（destroy）

`destroy=on` 时 `psycho-frame verify` 追加一组硬检查，把纪律从文档约定变成可失败的门禁。它只加严，
不改动其他六把开关；默认关闭，常规提交不付这份成本。

追加的检查（缺一即 `verify` 失败）：

1. **checkout 纪律**：Local 运行 `task check`，检查任务 worktree、状态、孤儿 worktree、根分支及 hooks 隔离（[cookbook](cookbook/parallel-worktrees.md)）。Multica 使用平台 checkout。
2. **任务绑定**：Local 通过分支名或唯一活跃任务卡绑定；Multica 开工使用 Issue 并在线核对项目与仓库（[仓库工作流](workflows.md)）。
3. **显式基线**：必须 `--base <父分支 ref>`，绝不猜 `origin/<branch>`。
4. **决策记录**：改动面须保留有效新增或修改的记录，删除不计；微小改动也须携带。
5. **提交绑定**：`base..HEAD` 每个非合并提交含 Local 的 task_key 或 Multica 的 `Issue-Key` trailer。
6. **凭据扫描**：读取 index、工作树及显式范围内各提交 blob，含中间提交；跳过项列于 notes，
   命中不回显内容；假阳性在该行加 `psycho-frame:allow-secret`。
7. **本地全量矩阵**：配置 `destroyChecks` 列出的命令逐条执行，任一失败即门禁失败；该字段不写
   `verify` 自身（会自递归）。

```sh
psycho-frame mode set destroy=on
psycho-frame verify --base main
```

CI 显式使用 `verify --ci`，Local 传 `--base`，Multica 传 GitHub 事件。它检查文档、提交任务绑定、决策和凭据。Local 的 `destroy=off` 仅 tasks/reports 收尾可免决策；Multica 提交按 Issue 契约验证。完整历史由 checkout 提供，destroyChecks 配置照常校验、命令矩阵由 CI jobs 执行。
首次空仓库以根提交作基线，当前树仍扫描，基线之前的历史不扫描。

## 沟通语域（audience）

`audience` 决定对话与报告面向谁：`expert`（默认）、`product`、`novice`。

硬规则：语域只改变措辞与解释深度，不改变结论、取舍与失败细节的完整度；三档都必须给出下一步与
失败怎么办。

| 取值 | 面向 | 术语 | 必须给到 |
| --- | --- | --- | --- |
| `expert` | 工程师 | 直接用（worktree、merge-base、门禁、task_key），不解释常识 | 结论先行；路径、命令、退出码、失败细节 |
| `product` | 产品/业务读者 | 首次出现给一句人话，之后沿用 | 用户影响、范围、风险、优先级、退路 |
| `novice` | 新使用者 | 用类比解释一次并全篇一致 | 每步"在做什么/为什么/看得见的结果"、可复制命令、失败处置 |

## 工程化（engineering）

`engineering=on` 时 Agent 在方案阶段逐项过一遍工程化清单，并在计划或报告中给出结论（Multica 记在 Issue）：允许逐项
"无影响"，不允许整段跳过。

1. 结构边界与依赖方向
2. 失败模式与错误处理
3. 可测试性
4. 可观测性
5. 性能与规模
6. 兼容与迁移
7. 回滚路径
8. 决策记录归属

`off`（默认）不强制，Agent 可自愿过一遍。

## 两条轴如何叠加

静默的是措辞，不是判断：`engineering=on` 时清单始终被过一遍，非专业语域只改变呈现方式。

| engineering | audience | 输出方式 |
| --- | --- | --- |
| `on` | `expert` | 清单逐项写结论，用术语，含失败模式与回滚 |
| `on` | `product` | 清单照过，输出为"用户影响 / 范围 / 风险 / 退路"，术语首次出现解释一次 |
| `on` | `novice` | 清单照过，输出为"这么做以后会怎样、不做会怎样"，给命令与失败处置 |
| `off` | 任意 | 不强制过清单 |

## 调整

```sh
pnpm exec psycho-frame mode                      # 查看七把开关
pnpm exec psycho-frame mode set audience=novice  # 换语域
pnpm exec psycho-frame mode set engineering=on   # 打开工程化
pnpm exec psycho-frame mode set destroy=on       # 门禁拉满
pnpm exec psycho-frame mode reset                # 恢复默认
```

对话中直接要求即可，Agent 用 `mode set` 持久化到配置；配置是唯一真源，对话不产生第二事实源。

门禁只校验取值合法：语域是否真的落地由报告与审查承担，不存在"配置成 product 就算说人话"的机器保证。
