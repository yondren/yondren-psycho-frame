# 完整迁移至 Multica

Psycho Frame 的 `workflow migrate --detach` 从消费者仓库导入历史，并在平台回读通过后清理骨架。0.6.0 和 0.7.0 候选项目都可作为迁移来源。仓库日常离线开工继续使用 `init`、`adopt` 和 `task start`。双模式切换见[仓库工作流](workflows.md)。

## 准备

选定接收旧任务的 Multica 项目和该工作区内的 Docs 文件夹。用已授权的 Multica CLI 在源仓库的独立根 checkout 执行。正式项目切换前，从独立副本向隔离目标演练。旧 worktree 的改动先交接并保留提交，再用 Git 安全移除 worktree。迁移会列出本地分支及分支 tip，备份 Git bundle 并保留这些分支。

```sh
psycho-frame workflow migrate --detach --to multica \
  --workspace <workspace-uuid> --project <project-uuid> --folder <folder-uuid> \
  --dry-run --json
```

- 旧任务映射为 `NOT_STARTED → todo`、`IN_PROGRESS → in_progress`、`BLOCKED → blocked`、`DEFERRED → backlog`、`DONE → done`。自定义工作流用 `--status-map <JSON 文件>` 覆盖相应键。迁移保持 Issue 未分派。带自动处理器的状态先从无处理器列创建，再通过 `--no-start` 切入。
- 预览列出任务、原日期、报告与附件、Docs、Skills、worktree、拟清理文件及保留路径。不能唯一对应到一个任务的报告作为历史 Docs 导入。确认其中的业务资料与项目独有约束使用 `--keep <path>` 保留，选项可重复。可用 `--from-template <package/template>` 识别旧版默认内容。审查过的定制模板文件可用 `--remove <path>` 纳入迁移。正文、关联信息和原始阻塞或延期原因随 Issue 导入。
- 纯骨架 CI 按模板识别并删除。保留的 CI 应改用独立工程门禁，预览会列出仍引用旧门禁的自定义 GitHub Actions 或 GitLab CI。复杂锁文件需要先更新，内置更新覆盖 pnpm v9 和 npm v2/v3 的常见根依赖布局。核对业务文档构建读取的 Markdown 和相关图片，使用 `--keep` 显式保留。
- 历史执行报告随 Issue 正文导入，报告引用的本地附件在 Issue 上上传并下载校验。Docs 以子文件夹保存 Markdown，保留 Git 历史定位并更新已迁移的相对链接。Docs 导入文本，业务图片与其他未识别的二进制资产保留在 Git。原 PR 链接随正文保留，Git 分支与提交列入迁移索引。
- 迁移索引记录原工作模式、工程门禁、知识和 Skills。由项目维护者从索引登记项目常驻上下文，并为需要预设的 Agent 绑定导入的 Skills。继续执行实际任务前，核对平台 checkout 资源与业务 CI。

- 保留的 Markdown 和 MDX 文件仍指向拟清理路径时，预览列出来源和目标。修正引用或调整保留路径后重新预览。应用和续跑都会在清理前检查这些引用。

## 应用和续跑

用原预览参数，把 `--dry-run` 替换为 `--apply <id>`。备份默认保存到 `~/.psycho-frame-backups/<id>`，也可用 `--backup-dir <仓库外目录>`。位置为备份父目录，预览、应用、续跑和回滚要使用相同位置。备份包含 `files.tar.gz`、`repo.bundle`、`manifest.json`、`mapping.json` 和 `migration.json`。迁移会验证文件字节、原权限清单和 Git bundle 的可恢复性。仓库中已修改或未跟踪的常规业务文件也进入私有备份。凭据文件留在原有位置。

```sh
psycho-frame workflow migrate --detach --resume <id> --json
psycho-frame workflow migrate --detach --rollback <id> --json
```

操作日志保存原新标识，平台写入结果未知时按源标识回读。远端同名内容冲突或本地发生后续编辑时，命令报告冲突并保护现有内容。旧备份里的 pnpm 清理计划与当前版本生成的结果不一致时，先回滚再重新预览。强制终止进程后，确认原进程已退出再移除 Git 私有目录中的 `psycho-frame/migrate.lock` 与备份父目录内对应的 `<id>.lock`。语法错误退出 2。阻塞或执行错误退出 1。预览无阻塞、执行完成及重复确认退出 0。使用 `--json` 时，失败诊断和正常结果均进入 stdout。

### 将已完成任务归档到 Docs

在预览和应用中加 `--archive-done`。它按状态映射的结果分流。映射到 `done` 的任务放入目标 Docs 下的「归档任务」子文件夹，以原任务编号为标题。其他任务创建未分派的 Issue。默认按完整任务清单创建 Issue。预览的 `taskCounts` 分别给出 Issue 与归档 Doc 的数量，`tasks` 中每条任务的 `destination` 为 `issue` 或 `doc`。续跑与回滚使用同一计划 ID 和备份，并从备份读取归档模式。

归档 Doc 包含任务正文、对应报告与附件清单。跨任务的 Markdown 链接指向目标 Issue 或归档 Doc。迁移索引可以按原任务编号找到归档，`mapping.json` 的 `archivedTasks` 保存归档 Doc 和附件清单的 UUID。任务若已有旧计划创建的迁移 Issue，归档模式会报告冲突，可继续用旧计划完成迁移。

归档附件分片保存在同一 Docs 文件夹内。用归档正文提供的附件清单 Doc UUID 恢复原始字节。命令使用当前 Multica CLI 的 Docs 访问权限，校验 SHA-256 后创建新的本地文件。如果未设置 `MULTICA_WORKSPACE_ID`，需显式传入 `--workspace`。

```sh
psycho-frame workflow archive-download <manifest-doc-uuid> \
  --workspace <workspace-uuid> --output <new-file>
```

## 清理前验证

Docs 回读允许平台规范化普通文本实体、空行和列表续行缩进，也允许去掉紧凑列表项的段落包装，或将纯文本网址转成指向原网址的链接。正文、项内段落、列表层级、链接目标和代码内容都要一致。续跑复用原 Doc ID。追加「迁移引用」或调整顶层 Markdown 缩进时，平台按刚核对的完整原文做精确替换，再回读最终正文。旧版写入合并了有序列表时，续跑核对首两版历史以及正文和链接，再恢复列表与标题边界。并发编辑导致原文无法匹配或回读出现额外内容时，命令保留人工编辑并在清理前停止。

应用和续跑在清理前检查全部 Docs 最终正文指向拟删除路径的引用。附件指向回读并校验过的下载目标。Skill 和历史 Git 文件可在对应文档的「迁移引用」中按 Skill UUID 或 Git 提交与路径读取。任何悬空引用都会列出来源文档和目标路径并停止清理。修复冲突后用原计划 ID 和备份续跑。

## 恢复与重新接入

`--rollback` 从归档恢复受迁移修改的文件、权限及本地绑定。人工作出的后续修改需要先合并。按索引核对已创建的 Issue、Docs、Skills 和迁移后新增的记录。迁移已进入 Git 时可用 revert PR。需要重建迁移前 checkout 时，可以另建仓库克隆 `repo.bundle`，再核对清单并在该副本恢复归档。

迁移后的业务仓库可以直接运行 `psycho-frame adopt` 安装当前 Local 骨架，再按 [Local 开工流程](cookbook/parallel-worktrees.md) 启动新任务。复用现有业务文件时，按生成的开发工作流接入独立 Local 门禁。
