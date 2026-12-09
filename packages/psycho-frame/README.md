# yondren-psycho-frame

见山处（Yondren）精神力骨架开发框架：文档优先的工程骨架，任务、决策、报告、事实四层
分离，门禁机器可校验。零运行时依赖（仅 Node ≥ 18.20 内置模块），任何新项目或旧项目都
可安装。

## 安装

```sh
npm create yondren-psycho-frame@latest   # 新项目脚手架（等价 npx ... init）
npx yondren-psycho-frame init 目录        # 新项目：目标目录须为空
npx yondren-psycho-frame adopt 目录       # 旧项目：只增不改，绝不覆盖既有文件
npm install -g yondren-psycho-frame       # 全局安装：任意目录可用，self-upgrade 自动升级
pnpm add -D yondren-psycho-frame          # 作为 devDependency，门禁随版本升级
```

生成后显式运行 `pnpm install`，再执行 `pnpm verify:docs`；脚本不会自动安装依赖。
模板 pnpm 工作流需要 Node ≥22.13 与 pnpm 11.20.0；单独 CLI 支持 Node ≥18.20。
一个 checkout 统一使用一种包管理器。

交互终端运行任意命令时静默检查最新版本并在有新版时提示（24h 节流、离线静默、
非交互终端跳过）；设 `PSYCHO_FRAME_NO_UPDATE_CHECK=1` 关闭。

## 命令

| 命令 | 作用 |
| --- | --- |
| `verify [--json] [--ci] [--base <ref>] [--event <name> --event-file <file>]` | 文档门禁：链接/锚点、决策结构与格式、任务头字段、字数预算、工作模式取值；`--json` 输出 `{ formatVersion, ok, count, destroy, ci, checks, notes, errors }`；`workMode.destroy=on` 时追加毁灭门禁（按工作流验证 checkout、任务标识、决策记录、凭据扫描、`destroyChecks` 全量矩阵），本地毁灭门禁 `--base` 必填。CI 的 Local 模式使用 `--ci --base <ref>`，Multica 使用 `--ci --event pull_request\|push --event-file <file>`；业务矩阵由 CI 执行，语义见 [工作模式](https://github.com/yondren/yondren-psycho-frame/blob/main/docs/modes.md) |
| `scope --base <ref>` | 四层改动面报告（committed/staged/unstaged/untracked，JSON） |
| `mode` | 查看当前工作模式（七把开关）；`mode set <key>=<value>` 设置并写回配置，`mode reset` 恢复默认。退出码 1 为取值非法或配置读写失败，2 为命令语法或未知键 |
| `task start <task_key> [--base <ref>]` | 一条命令开任务 worktree：建分支与 `.worktrees/<task_key>`、登记任务卡与报告占位、隔离 worktree 级 `core.hooksPath`，缺 `.worktrees/` 时补 `.gitignore`；幂等，只能从主 checkout 执行 |
| `task check [--json]` | worktree 纪律检查：`IN_PROGRESS` 必须有 worktree、`DONE` 不留 worktree、无孤儿、根 checkout 不检出任务分支、各 worktree 的 `core.hooksPath` 互不相同 |
| `cookbook new <slug> [--title <标题>] [--budget <正整数>]` | Local 新增 `docs/cookbook/<slug>.md` 骨架、在 cookbook 索引追加一行、在 `budgets` 登记字数上限（默认 400）；已存在时幂等跳过。Multica 使用 `workflow knowledge create`，判定标准见 [整理 cookbook](https://github.com/yondren/yondren-psycho-frame/blob/main/docs/cookbook/authoring-cookbooks.md) |
| `upgrade [目录]` | 骨架一键升级：模板优先，被覆盖的本地改动备份到 `.psycho-frame-upgrade/`，配置增量合并（对象键下探一层补缺），README.md 保留本地；`--dry-run` 只预览，`--exit-code` 让预览有变更时退出码 1；无目录参数时定位 git 仓库根；非骨架项目、框架源码仓库与 linked worktree 中止（升级改的是全仓库共享的根文件，须在根 checkout 原地执行，见 [骨架升级](https://github.com/yondren/yondren-psycho-frame/blob/main/docs/cookbook/skeleton-upgrade.md)） |
| `self-upgrade` | CLI 自身升级：npm 全局安装自动 `npm install -g` 到最新版，其余安装方式打印对应指引；`--check` 只查询（退出码 0=最新、1=落后） |
| `init [目录]` | 新项目脚手架，生成知识四层 + AGENTS.md + 配置 |
| `adopt [目录]` | 旧项目采纳，add-only：已存在的文件跳过并报告 |
| `workflow migrate --detach` | 导入旧任务、报告、知识及 Skills，验证私有备份和平台回读后清理骨架。完整参数、状态映射和历史恢复见 [完整迁移至 Multica](../../docs/multica-detach.md) |
| `workflow tidy --dry-run` | 离线预览 DONE 任务、报告归档及停用提示词清理。按预览 ID 应用，保留原编号、附件和链接，兼容裸路径、异名、共享报告及明确的报告豁免。可加 `--multica` 整理旧本地任务指令。完整参数见 [仓库内整理](../../docs/workflows.md#仓库内整理) |
| `doctor [目录]` | 默认定位 Git 根，显式目录相对 cwd；结构漂移检查：必需文件、配置、脚本、骨架漂移（与模板不一致的骨架文件数与缺失数），以及领先集成分支的本地分支（未合流的任务分支） |
| `help [命令]` | 无参数打印全量用法；带命令名打印该命令专属帮助；任意命令加 `--help` / `-h` 等价于 `help <命令>` |
| `version` | 输出版本号（等价 `--version` / `-v`） |

## 配置

仓库根可选 `.psycho-frame.json`：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `decisionClasses` | 6 个内置类别 | `decisions/` 类别封闭集合 |
| `taskStatuses` | 5 个内置状态 | `tasks/` 状态枚举 |
| `workMode` | `{ plan: "on", confirmAmbiguous: true, fleet: "off", merge: "ask", destroy: "off", audience: "expert", engineering: "off" }` | 每次会话行为开关：纪律 `plan` / `confirmAmbiguous` / `fleet` / `merge` / `destroy`（on 时 `verify` 拉满），加沟通语域 `audience`（expert/product/novice，决定措辞与解释深度）与工程化 `engineering`（on/off，强制逐项过工程化清单）；语义与耦合矩阵见 [docs/modes.md](https://github.com/yondren/yondren-psycho-frame/blob/main/docs/modes.md)；用 `mode` 命令调整 |
| `destroyChecks` | 无（矩阵为空） | `destroy=on` 时逐条执行的命令数组（本地全量矩阵），任一失败即门禁失败；不得包含 `verify` 自身 |
| `budgets` | 无（不启用） | `{ 文件路径: 字数上限 }`，CJK 逐字计 1、拉丁/数字串计 1 词，超限门禁失败 |
| `webRoots` | `[]` | 网站相对目录前缀（以 / 结尾），允许其中 Markdown 的站内根链接 |
| `ignore` | 无 | 相对根的前缀列表，跳过门禁 |

门禁只写当前状态、每个事实只有一个家、每个非平凡变更携带决策记录——制度文本全部在
模板内，init/adopt 后即可阅读 AGENTS.md。

## 许可

MIT（见仓库 LICENSE）。

仓库工作流支持 `local` 和 `multica`。配置、在线检查、迁移、Docs 知识管理和回滚见 [仓库工作流](../../docs/workflows.md)。
