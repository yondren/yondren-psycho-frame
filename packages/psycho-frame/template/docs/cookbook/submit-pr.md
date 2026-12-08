# 提 issue 与 PR

## 1. 确认任务与基线

- `local` 在任务 worktree 交付，核对 `task_key` 与目标分支。同类问题先查已有 GitHub issue。
- `multica` 从现有 Issue 及平台 checkout 开工。按 [仓库工作流](../workflows.md) 在线核验 Issue、远端与 PR 基线，沿用平台分支。

## 2. 准备提交

按 [开发工作流](../development.md) 取改动面并跑最窄验证。同步文档与决策。提交含本地 `task_key` 或 `Issue-Key: TEAM-123` trailer，切换模式的提交同时包含两者。推送前查询该分支已有 PR。

## 3. 提交审查

使用 [PR 模板](../../.github/PULL_REQUEST_TEMPLATE.md)，写清范围、改动面、命令与退出码、决策和回退。保存正文到被忽略的 `.local/pr.md`。

```sh
gh pr list --head "<当前分支>"
gh pr create --base "<基线>" --head "<当前分支>" \
  --title "<PR 标题>" --body-file .local/pr.md
```

本地标题包含 `task_key`，Multica 标题为 `TEAM-123: 摘要`。也可从 GitHub 比较页提交同一标题和正文。

## 4. 验证与回链

核对 GitHub 检查和当前 head SHA。CI 失败时追加修复提交，重写已推历史需租约保护。Multica 用 `multica issue pull-requests <issue-id>` 回读 PR URL 与关联来源，必要时对已同步的 PR 手动 link。评审人与合并者按项目流程验收，squash 时保留 Issue trailer。
