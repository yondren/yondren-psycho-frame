# 仓库工作流

`.psycho-frame.json` 的 `workflow` 选择仓库工作流。旧配置缺少该字段时沿用 `local`，由任务卡和本地 worktree 管理开工。Multica 使用 Issue 和平台 checkout。日常开关由独立的 [workMode](modes.md) 管理，使用 `psycho-frame mode set/reset` 调整。

```json
{
  "schemaVersion": 1,
  "mode": "multica",
  "repo": "github.com/org/repo",
  "baseBranch": "main",
  "issuePrefix": "TEAM"
}
```

把该对象放在配置的 `workflow` 字段。Git 只跟踪模式、GitHub 仓库、PR 基线与 Issue 前缀。工作区、项目和资源 ID 由显式参数或迁移写入的 Git 私有绑定提供。多远端用 `--remote` 选定，fetch 与 push URL 都须属于目标仓库。

## 新建与开工

```sh
psycho-frame init my-project --workflow multica \
  --repo github.com/org/repo --base-branch main --issue-prefix TEAM \
  --workspace <workspace-uuid> --project <project-uuid>
```

先在目标项目关联 GitHub 仓库及基线。新目录使用远端 Git 查分支，初始化 Git 后设置匹配的远端。`adopt` 同样接受选项，现有文件留给维护者审查，已有骨架配置通过迁移切换。`psycho-frame workflow show` 查看仓库级模式。`psycho-frame doctor` 离线检查配置和骨架。

Multica 模式下，任务创建、分派、状态更新和验收都在目标项目的 Issue 中进行。Agent 从 Issue 和平台 checkout 开工，使用分配的分支。开工时在线核验，交付读同一份 [submit-pr](cookbook/submit-pr.md)。

```sh
psycho-frame doctor --multica --issue <issue-uuid-or-key> \
  --workspace <workspace-uuid> --project <project-uuid> --remote origin
```

目标分支当前 SHA 必须包含在 checkout 中。资源显式 ref 须匹配分支名，未填 ref 时使用 GitHub 默认分支。`doctor --multica` 接受 `--json`。`destroy=on` 的 Multica 本地验证需要显式 `--base`，逐提交检查 Issue trailer、决策、凭据及本地矩阵。

完整导入历史并清理仓库骨架见 [完整迁移至 Multica](multica-detach.md)。

## 仓库内整理

在旧项目的根 checkout 运行离线预览。`DONE` 任务进入 `tasks/archived/`，其报告进入 `reports/archived/`。接受旧式仓库相对裸路径和卡片相对 Markdown 链接。共享报告仅移动一次，若仍为未完成任务所引用则保留在原处。明确记录报告豁免的卡片保留原说明，缺失报告且无豁免会阻止整理。任务文件名、编号、正文和报告附件保留，Markdown 链接随路径更新。归档任务仍可按任务编号查找，原编号不得重用。进行中的 tasks 和 worktree 可继续开工。

```sh
psycho-frame workflow tidy --dry-run --json
```

可在预览中逐项指定已停用的旧骨架技能文件。将原发布包解出到仓库外，再提供 `--from-template` 与可重复的 `--retire-prompt`。清理仅接受与原模板内容一致、无其他技能目录文件且无现存 Markdown 引用的 `.agents/skills/<name>/SKILL.md`。项目自定义、仍被引用或无法匹配的提示词列为保留。

```sh
psycho-frame workflow tidy --dry-run --json \
  --from-template ../legacy/package/template \
  --retire-prompt .agents/skills/author-cookbook/SKILL.md
```

预览中的 `tasks` 列出归档源、目标、编号及原报告豁免说明，`prompts` 列出清理判断，`changes` 列出文件级改动。确认后使用同一组参数，将 `--dry-run` 替换成 `--apply <id>`，其中 ID 来自预览。计划绑定当前提交及变更文件摘要。目标冲突、无法安全改写的 Markdown 链接和失效计划都会停止执行。复查 `verify` 后提交 Git。重复预览返回零改动时，应用返回 `unchanged`。命令只访问本地文件和 Git，退出码 0 表示成功、1 表示执行或预览阻塞、2 表示参数错误。

已经用 Multica 接单的项目可加 `--multica` 同步整理仓库指令。此选项离线检查根 `AGENTS.md`、其中链接的开发手册及技能。预览 `instructions` 给出路径、行号及段落差异。`rewrite` 是可直接应用的旧骨架文本，`review` 是需要人工判断的段落，例如混入发布约束的旧开工提醒。平台运行时管理块逐字节保留。用相同选项和预览 ID 应用：

```sh
psycho-frame workflow tidy --multica --dry-run --json
psycho-frame workflow tidy --multica --apply <预览-ID> --json
```

## 从 0.6.0 切换

1. 在干净的根 checkout 建迁移分支。从发布包解出 `package/template/` 作为旧模板。备好同版本的候选 CLI 依赖，有锁文件时由维护者更新并提交。
2. 完成或交接 `IN_PROGRESS`、`BLOCKED`，收束现有 worktree。继续推进的 `NOT_STARTED` 和 `DEFERRED` 在目标项目创建或复用 Issue，并用 `--handoff <JSON>` 将旧 key 映射到该 Issue 的 UUID 或 key。暂停或归档的任务可登记为 `"defer"` 或 `"archive"`。在接手的 Issue 写明旧任务卡和报告的位置，后续状态在 Issue 更新。迁移前的任务和报告可随下述知识迁移登记为历史 Docs，后续执行记录进入 Issue。
3. 预览并审查拟更新文件、旧任务、资源动作和基线 SHA。已定制且两侧都变化的模板文件先手工合并并提交，再以 `--keep <path>` 确认保留，可重复指定。保留定制任务指令时，先将本地任务卡规则限定在 Local 模式。项目 README、自建文件和已存在的业务脚本保留。
4. 用同一组目标参数和 `--apply <id>` 应用。默认复用资源，项目确实缺少目标仓库时可在两步中显式加入 `--add-repo-resource`。检查通过后提交迁移决策及对应的两种提交标识，走评审 PR。
5. 完成下方知识迁移，评审 Docs 回读、历史任务交接以及新的文档与提示词入口。

```sh
psycho-frame workflow migrate --to multica --dry-run --json \
  --repo github.com/org/repo --base-branch main --issue-prefix TEAM \
  --workspace <workspace-uuid> --project <project-uuid> --remote origin \
  --from-template <released-package/template> --handoff <handoff.json>
```

`--handoff` 只在需要登记去向时传入。切换时默认固定当前 CLI 版本，也可用 `--cli-package <确切版本或 file:tarball>` 指定构建产物。未发布候选版需提供可安装的产物，提交前更新适用的锁文件。已有自定义 Actions 时，手工并入事件门禁，再使用 `--keep`。

预览仅读取文件、Git 和目标服务。操作日志和备份在当前 Git 私有目录的 `psycho-frame/` 下。重复应用同一计划会核对完成结果。中断后用 `workflow migrate --resume <id>` 接续，资源写入结果未知时先回读，出现歧义需维护者确认。用 `workflow migrate --rollback <id>` 回退未提交的工作树文件和本地绑定。回退前取消暂存，后续人工编辑需要先合并。新增平台资源由维护者查看使用情况后处理。进程被强制终止后，确认进程退出再移除遗留的 `psycho-frame/migrate.lock` 空目录并恢复。

已提交的迁移走 revert PR。也可用 `--to local --dry-run` 后应用明确的模式切换，保留支持双模式的模板和候选 CLI。先在 Issue 中交接活跃工作。若还需降回 0.6.0，先由双模式门禁验收回退，下一步再恢复旧版依赖和 CI。

## 知识与预设提示词

Multica 的项目知识文件夹承载架构、开发规范、cookbook、决策和历史报告。现行任务及单次执行证据归 Issue。先在项目上下文登记目标 Docs 文件夹 UUID，Agent 从该文件夹读取、创建或编辑知识，使用 `mention://doc/<UUID>` 在 Issue 与文档中互链。

仓库保留生效的 `AGENTS.md`、`.agents/skills/`、工作模式配置、CI 与构建依赖，以及决策的最小工程证据。常驻指令、五问、规划和验证规则继续自动触发，具体知识按需加载。遇到 `Psycho Frame Docs` 引用执行 `psycho-frame workflow knowledge read <仓库相对路径>`。该命令也可读取尚在仓库的普通文档。新决策正文在 Docs 编写，PR 的决策记录保留标题、状态、各必要章节的工程摘要与 Docs 链接。

迁移以已提交的 Markdown 为源，选定目标文件夹并按路径预览。构建要读取正文的文件、自身的工作流入口和 Agent 自动发现文件留在仓库。历史任务与报告也可选。示例中两个文件一次迁移，已有相对文档链接改为 Multica Docs 链接，其他相对链接指向原 Git 提交。

```sh
psycho-frame workflow knowledge migrate --folder <folder-uuid> --issue <issue-id> \
  --workspace <workspace-uuid> --project <project-uuid> \
  --file docs/architecture.md --file docs/development.md --dry-run
```

用同一参数及 `--apply <id>` 执行。逐文档回读核对成功后，Git 原路径替换为链接、标题和门禁字段。处理跨文档引用时链接至 Docs 文档，细节锚点可在文档内查找。检查 `verify`、提交迁移证据。中断后使用原命令重试，重名且正文不一致时先人工合并。同一目录的 Markdown 图片及附件需要单独处理，CLI 不上传附件。恢复旧正文可从迁移前 Git 提交取回，平台已创建文档由维护者审查处理。

新增文档先在 `.local/` 写好正文，再直接创建 Docs。更新用 `multica doc edit` 或带当前 revision 的 `doc update`。使用 Issue 发表评论记录交付、验证、变更范围和 Docs 链接。后续文档变更维护 Docs 正文，Git 保留必要引用与工程证据。对于旧版 Local，继续使用原文件工作流。

```sh
psycho-frame workflow knowledge create --folder <folder-uuid> --issue <issue-id> \
  --workspace <workspace-uuid> --project <project-uuid> \
  --title 'docs/cookbook/example.md' --content-file .local/example.md
```

Multica 下 `cookbook new` 引导使用上述 Docs 入口。新 cookbook 依照原五问、编号步骤和验证清单规范写正文，并在项目知识索引登记链接。每次运行以实际 Issue、项目和仓库绑定核验目标。

## GitHub 门禁

工作流在 PR 打开、重开、更新提交及编辑时运行。CI 使用事件里的 base/head 及 GitHub 合并结果。PR 标题为 `TEAM-123: 摘要`，范围内每个非合并提交包括一个匹配的 `Issue-Key: TEAM-123`。配置基线 push 检查新增非合并提交，每个提交可关联不同 Issue。squash 时最终提交需带 trailer。全零 before 从初始历史开始校验，常规 push 需要 fast-forward。合并提交进入凭据扫描。

模式切换的 PR 和基线 push 同时检查旧任务 key、新 Issue trailer 和迁移决策。已启用 Multica 后，变更 repo、baseline 或前缀先经 local 过渡。CI 在当前文件、提交快照和受跟踪文件上复用文档、决策和凭据检查，使用 GitHub 只读权限。线上 Issue 归属与 PR 回链在 Multica 验证。


堆叠 PR 可通过根配置 `stackedReviewBase` 的 `ref` 和完整 `sha` 临时固定评审基线。事件中的 base 必须精确匹配，base 与 head 的 Multica 配置一致，且 head 包含该提交。正式集成分支仍由 `workflow.baseBranch` 定义。
