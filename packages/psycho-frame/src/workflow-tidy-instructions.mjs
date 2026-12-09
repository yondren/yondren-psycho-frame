import MarkdownIt from './vendor/markdown-it.cjs'

const markdown = new MarkdownIt({ html: true })
const legacy = [
  /\btask start\b|git worktree (?:add|remove)|合入本地/i,
  /(?:建|开|新增|创建|登记|更新|补登|回写|关闭).{0,12}(?:任务卡|本地任务|任务状态)/,
  /(?:任务卡|任务状态).{0,12}(?:登记|回写|真源)|(?:置|回写).{0,8}(?:IN_PROGRESS|DONE)/,
  /(?:写|同步|记录|产出)(?:本地|执行|任务)?报告|reports\/<task_key>|(?:提交|PR 标题).{0,12}task_key|同步任务卡与报告/,
]

const issue = 'Multica 任务使用当前 Issue 和平台提供的 checkout。验证结果和任务状态记录在 Issue。'
const rootRules = new Map([
  [
    '本文件只放每次会话必须在场的常驻命令，每条 1–3 句并链接它的"家"。 文档分层与书写规则见 [docs/AGENTS.md](docs/AGENTS.md)；决策记录规则见 [decisions/README.md](decisions/README.md)；任务规则见 [tasks/README.md](tasks/README.md)。',
    '本文件只放每次会话必须在场的常驻命令，每条 1–3 句并链接它的"家"。\n文档分层与书写规则见 [docs/AGENTS.md](docs/AGENTS.md)；决策记录规则见\n[decisions/README.md](decisions/README.md)。',
  ],
  [
    '文档分层与书写规则见 [docs/AGENTS.md](docs/AGENTS.md)；决策记录规则见 [decisions/README.md](decisions/README.md)；任务规则见 [tasks/README.md](tasks/README.md)。',
    '文档分层与书写规则见 [docs/AGENTS.md](docs/AGENTS.md)；决策记录规则见 [decisions/README.md](decisions/README.md)。',
  ],
  ['- 文档只写当前状态，不写变更史；变更史放 commit 与 reports/。', '- 文档只写当前状态，变更史记录在提交与 Multica Issue。'],
  ['- 任务状态真源在 tasks/（Git 内），开工前先登记任务并置 `IN_PROGRESS`。', '- ' + issue],
  [
    '- 每个任务一个 git worktree：开工前 `psycho-frame task start <task_key>` 一条命令建分支、worktree、任务卡与 hooks 隔离，`psycho-frame task check` 校验纪律；并行任务永不共享 checkout，流程见 [docs/cookbook/parallel-worktrees.md](docs/cookbook/parallel-worktrees.md)。',
    '- 并行任务使用各自的平台 checkout。',
  ],
  ['- 每个任务一个 git worktree，并行任务永不共享 checkout；流程见 [docs/cookbook/parallel-worktrees.md](docs/cookbook/parallel-worktrees.md)。', '- 并行任务使用各自的平台 checkout。'],
  ['- 合流采用 `auto`：任务验证与提交完成后，按[合流规则](docs/cookbook/parallel-worktrees.md#5-合流)自动合入本地 `main`。', ''],
  ['- 提交信息必须包含 task_key；禁止 raw `--force` 推送，重写已推历史必须租约保护。', '- 禁止 raw `--force` 推送，重写已推历史必须租约保护。'],
])

const developmentRules = new Map([
  ['2. 按[任务规则](../tasks/README.md)登记任务并置 `IN_PROGRESS`。', '2. ' + issue],
  ['3. 按[worktree 手册](cookbook/parallel-worktrees.md)隔离工作区。', '3. 在平台提供的独立 checkout 内执行改动。'],
  ['5. 按[报告规则](../reports/README.md)记录实际结果，同步事实与决策。', '5. 将实际结果回贴 Issue，同步事实与决策。'],
  ['6. 运行 `pnpm verify:docs`，提交信息包含 task_key，再更新任务状态。', '6. 运行 `pnpm verify:docs`，按平台流程提交。'],
  ['微小改动指单点文案或无方案分歧的局部调整，可跳过第 2、3 步；提交前补登记，豁免报告与决策记录。', '微小改动指单点文案或无方案分歧的局部调整，豁免决策记录。'],
  [
    '2. 开工：`psycho-frame task start <task_key>` 一条命令登记任务（`IN_PROGRESS`）、建 worktree 与报告 占位并隔离 hooks（[cookbook/parallel-worktrees.md](cookbook/parallel-worktrees.md)）；微小改动 （单点文案、无方案分歧）可跳过，但须在提交前补登记，且不写 reports/ 与决策记录。',
    '2. ' + issue,
  ],
  [
    '5. 同步：非平凡变更更新或新增 decisions/ 决策记录与 reports/<task_key>.md（微小改动豁免）。',
    '5. 同步：非平凡变更更新或新增 decisions/ 决策记录。将验证结果回贴 Issue。',
  ],
  [
    '6. 门禁：`pnpm verify:docs` 通过后提交，提交信息含 task_key；完成顺序（含合流）见 [tasks/README.md](../tasks/README.md)。',
    '6. 门禁：`pnpm verify:docs` 通过后按平台流程提交。',
  ],
])

const handoffRules = new Map([
  ['- review 意见：逐条回复并追加提交，不静默改范围；范围变化就同步任务卡与报告。',
    '- 逐条回复评审意见并追加提交，在 Issue 同步范围变化。'],
  ['- PR 标题含 task_key，正文含验证命令与退出码。', '- PR 关联当前 Issue，正文含验证命令与退出码。'],
])

const rules = new Map([...rootRules, ...developmentRules, ...handoffRules])
const marker = /^<!-- (BEGIN|END) MULTICA-RUNTIME\b[^\r\n]*?-->[ \t]*(?:\r?\n|$)/gm

// Split on managed markers before parsing Markdown, so even relative links inside
// the runtime block are copied verbatim during tidy's separate link rewrite.
export function editOutsideRuntime(file, source, edit) {
  let body = ''
  let start = 0
  let opening
  for (const match of source.matchAll(marker)) {
    if (match[1] === 'BEGIN' && !opening) {
      body += edit(source.slice(start, match.index), start)
      opening = match
    } else if (match[1] === 'END' && opening) {
      start = match.index + match[0].length
      body += source.slice(opening.index, start)
      opening = undefined
    } else {
      throw new Error(file + ' 的 Multica 管理块标记不成对')
    }
  }
  if (opening) throw new Error(file + ' 的 Multica 管理块标记不成对')
  return body + edit(source.slice(start), start)
}

export function tidyInstructions(file, source, findings) {
  return editOutsideRuntime(file, source, (text, offset) => {
    const lineOffset = source.slice(0, offset).split('\n').length - 1
    const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
    const newline = text.match(/\r?\n/)?.[0] ?? '\n'
    const edits = []
    for (const token of markdown.parse(text, {})) {
      const paragraph = token.type === 'paragraph_open' && token.level === 0
      const item = token.type === 'list_item_open' && token.level === 1
      const code = token.type === 'fence' && token.level === 0
      if (!paragraph && !item && !code) continue
      const [start, end] = token.map
      const before = lines.slice(start, end).join('').trimEnd()
      const key = before.split(/\r?\n/).map(line => line.trim()).join(' ')
      if (!rules.has(key)) {
        if (legacy.some(pattern => pattern.test(key))) findings.push({ path: file, line: lineOffset + start + 1, action: 'review', before })
        continue
      }
      const after = rules.get(key)
      findings.push({ path: file, line: lineOffset + start + 1, action: 'rewrite', before, after: after.replaceAll('\n', newline) })
      const contentEnd = start + before.split('\n').length
      const ending = lines[contentEnd - 1].match(/\r?\n$/)?.[0] ?? ''
      edits.push({ start, end: contentEnd, next: after ? after.replaceAll('\n', newline) + ending : '' })
    }
    for (const { start, end, next } of edits.reverse()) lines.splice(start, end - start, next)
    return lines.join('')
  })
}
