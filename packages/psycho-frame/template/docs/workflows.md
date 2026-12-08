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

## 从 0.6.0 切换

1. 在干净的根 checkout 建迁移分支。从发布包解出 `package/template/` 作为旧模板。备好同版本的候选 CLI 依赖，有锁文件时由维护者更新并提交。
2. 完成或交接 `IN_PROGRESS`、`BLOCKED`，收束现有 worktree。继续推进的 `NOT_STARTED` 和 `DEFERRED` 在目标项目创建或复用 Issue，并用 `--handoff <JSON>` 将旧 key 映射到该 Issue 的 UUID 或 key。暂停或归档的任务可登记为 `"defer"` 或 `"archive"`。在接手的 Issue 写明旧任务卡和报告的位置，后续状态在 Issue 更新。历史任务卡和报告留在 Git。
3. 预览并审查拟更新文件、旧任务、资源动作和基线 SHA。已定制且两侧都变化的模板文件先手工合并并提交，再以 `--keep <path>` 确认保留，可重复指定。保留定制任务指令时，先将本地任务卡规则限定在 Local 模式。项目 README、自建文件和已存在的业务脚本保留。
4. 用同一组目标参数和 `--apply <id>` 应用。默认复用资源，项目确实缺少目标仓库时可在两步中显式加入 `--add-repo-resource`。检查通过后提交迁移决策及对应的两种提交标识，走评审 PR。

```sh
psycho-frame workflow migrate --to multica --dry-run --json \
  --repo github.com/org/repo --base-branch main --issue-prefix TEAM \
  --workspace <workspace-uuid> --project <project-uuid> --remote origin \
  --from-template <released-package/template> --handoff <handoff.json>
```

`--handoff` 只在需要登记去向时传入。切换时默认固定当前 CLI 版本，也可用 `--cli-package <确切版本或 file:tarball>` 指定构建产物。未发布候选版需提供可安装的产物，提交前更新适用的锁文件。已有自定义 Actions 时，手工并入事件门禁，再使用 `--keep`。

预览仅读取文件、Git 和目标服务。操作日志和备份在当前 Git 私有目录的 `psycho-frame/` 下。重复应用同一计划会核对完成结果。中断后用 `workflow migrate --resume <id>` 接续，资源写入结果未知时先回读，出现歧义需维护者确认。用 `workflow migrate --rollback <id>` 回退未提交的工作树文件和本地绑定。回退前取消暂存，后续人工编辑需要先合并。新增平台资源由维护者查看使用情况后处理。进程被强制终止后，确认进程退出再移除遗留的 `psycho-frame/migrate.lock` 空目录并恢复。

已提交的迁移走 revert PR。也可用 `--to local --dry-run` 后应用明确的模式切换，保留支持双模式的模板和候选 CLI。先在 Issue 中交接活跃工作。若还需降回 0.6.0，先由双模式门禁验收回退，下一步再恢复旧版依赖和 CI。

## GitHub 门禁

工作流在 PR 打开、重开、更新提交及编辑时运行。CI 使用事件里的 base/head 及 GitHub 合并结果。PR 标题为 `TEAM-123: 摘要`，范围内每个非合并提交包括一个匹配的 `Issue-Key: TEAM-123`。配置基线 push 检查新增非合并提交，每个提交可关联不同 Issue。squash 时最终提交需带 trailer。全零 before 从初始历史开始校验，常规 push 需要 fast-forward。合并提交进入凭据扫描。

模式切换的 PR 和基线 push 同时检查旧任务 key、新 Issue trailer 和迁移决策。已启用 Multica 后，变更 repo、baseline 或前缀先经 local 过渡。CI 在当前文件、提交快照和受跟踪文件上复用文档、决策和凭据检查，使用 GitHub 只读权限。线上 Issue 归属与 PR 回链在 Multica 验证。
