import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { gitFixture, gitIn, taskText, tempDir, write } from './helpers.mjs'
import { findTaskCard } from '../src/worktree.mjs'

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const retired = '.agents/skills/author-cookbook/SKILL.md'
const customized = '.agents/skills/submit-pr/SKILL.md'
const custom = '.agents/skills/project-release/SKILL.md'

function fixture(t) {
  const root = fs.realpathSync(gitFixture())
  const temp = fs.realpathSync(tempDir())
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(temp, { recursive: true, force: true })
  })
  const template = path.join(temp, 'template')
  const legacy = process.env.PF_TIDY_LEGACY_TEMPLATE
  if (legacy) {
    fs.cpSync(legacy, template, { recursive: true })
    for (const name of fs.readdirSync(legacy)) {
      fs.cpSync(path.join(legacy, name), path.join(root, name === 'gitignore' ? '.gitignore' : name), { recursive: true })
    }
  }
  write(temp, 'package.json', '{"name":"yondren-psycho-frame","version":"0.6.0"}')
  if (!legacy) write(template, retired, '# Legacy author-cookbook\n\nOld preset.\n')
  // A template-identical file may be retired, while a customized copy must remain.
  if (!legacy) write(template, customized, '# Legacy submit-pr\n')
  write(root, retired, fs.readFileSync(path.join(template, retired)))
  write(root, customized, '# Project-specific release policy\n')
  write(root, custom, '# Project custom instruction\n')
  const config = JSON.parse(fs.readFileSync(path.join(root, '.psycho-frame.json')))
  delete config.workflow
  config.templateVersion = '0.6.0'
  write(root, '.psycho-frame.json', JSON.stringify(config))
  const done = 'tasks/2026-01-01-finished.md'
  const active = 'tasks/2026-01-01-active.md'
  const report = 'reports/finished.md'
  const attachment = 'reports/finished/evidence (1).bin'
  const bytes = Buffer.from([0, 1, 2, 255])
  write(root, done, taskText({ key: 'finished', report: '../reports/finished.md' }) +
    '\n[Active](2026-01-01-active.md)\n')
  write(root, active, taskText({ key: 'active', status: 'IN_PROGRESS', report: '../reports/active.md' }))
  write(root, report, '# Result\n\n[Attachment](<finished/evidence (1).bin>)\n\n[Card](../' + done + '#范围)\n')
  write(root, attachment, bytes)
  write(root, 'reports/active.md', '# Active\n\n[History](finished.md#result)\n')
  write(root, 'docs/history.md', '# History\n\n[Task][task]\n\n[task]: ../' + done + '#范围\n\n' +
    ' [Report](../reports/finished.md) and \x60[Example](../reports/finished.md)\x60.\n')
  gitIn(root, 'add', '-A')
  gitIn(root, 'commit', '-qm', 'old project')
  const options = ['--from-template', template, '--retire-prompt', retired, '--retire-prompt', customized]
  const run = (args, cwd = root) => spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, MULTICA_CLI_PATH: '/nonexistent/multica',
      MULTICA_WORKSPACE_ID: '', PSYCHO_FRAME_NO_UPDATE_CHECK: '1' },
  })
  const invoke = (args, code = 0) => {
    const res = run(['workflow', 'tidy', '--json', ...args])
    assert.equal(res.status, code, res.stdout + res.stderr)
    return JSON.parse(res.stdout)
  }
  const read = file => fs.readFileSync(path.join(root, file), 'utf8')
  return { root, template, options, run, invoke, read, done, active, report, attachment, bytes }
}

test('offline tidy archives DONE history, preserves attachments and active work, and repeats without changes', t => {
  const { root, options, run, invoke, read, done, active, report, attachment, bytes } = fixture(t)
  const activeOriginal = read(active)
  const start = run(['task', 'start', 'active'])
  assert.equal(start.status, 0, start.stdout + start.stderr)
  const before = gitIn(root, 'status', '--porcelain=v1')
  const preview = invoke([...options, '--dry-run'])
  assert.equal(gitIn(root, 'status', '--porcelain=v1'), before)
  assert.equal(invoke([...options, '--dry-run']).id, preview.id)
  const archivedTask = 'tasks/archived/2026-01-01-finished.md'
  const archivedReport = 'reports/archived/finished.md'
  assert.deepEqual(preview.tasks, [{ key: 'finished', entries: [
    { source: done, target: archivedTask }, { source: report, target: archivedReport },
  ] }])
  assert.equal(preview.prompts.find(row => row.path === retired).action, 'remove')
  assert.equal(preview.prompts.find(row => row.path === customized).action, 'keep')
  assert.equal(preview.changes.filter(row => row.action === 'remove-retired-prompt').length, 1)
  assert.equal(invoke([...options, '--apply', preview.id]).phase, 'complete')
  assert.equal(fs.existsSync(path.join(root, done)), false)
  assert.equal(fs.existsSync(path.join(root, report)), false)
  assert.match(read(archivedTask), /\[reports\/sample\.md\]\(\.\.\/\.\.\/reports\/archived\/finished\.md\)/)
  assert.match(read(archivedTask), /\[Active\]\(\.\.\/2026-01-01-active\.md\)/)
  assert.match(read(archivedReport), /\[Attachment\]\(<\.\.\/finished\/evidence%20%281%29\.bin>\)/)
  assert.match(decodeURIComponent(read(archivedReport)), /\[Card\]\(\.\.\/\.\.\/tasks\/archived\/2026-01-01-finished\.md#范围\)/)
  assert.deepEqual(fs.readFileSync(path.join(root, attachment)), bytes)
  assert.match(decodeURIComponent(read('docs/history.md')), /\[task\]: \.\.\/tasks\/archived\/2026-01-01-finished\.md#范围/)
  assert.ok(read('docs/history.md').includes('\x60[Example](../reports/finished.md)\x60'))
  assert.match(read('reports/active.md'), /\[History\]\(archived\/finished\.md#result\)/)
  assert.equal(read(active), activeOriginal)
  assert.equal(fs.existsSync(path.join(root, retired)), false)
  assert.equal(read(customized), '# Project-specific release policy\n')
  assert.equal(read(custom), '# Project custom instruction\n')
  assert.equal(findTaskCard(root, 'finished').file, archivedTask)
  assert.equal(run(['task', 'start', 'finished']).status, 1)
  assert.equal(run(['task', 'start', 'active']).status, 0)
  const gate = run(['verify', '--json'])
  assert.equal(gate.status, 0, gate.stdout + gate.stderr)
  const after = gitIn(root, 'status', '--porcelain=v1')
  const repeat = invoke([...options, '--dry-run'])
  assert.deepEqual(repeat.tasks, [])
  assert.deepEqual(repeat.changes, [])
  assert.equal(invoke([...options, '--apply', repeat.id]).phase, 'unchanged')
  assert.equal(gitIn(root, 'status', '--porcelain=v1'), after)
})

test('tidy rejects stale plans and destination conflicts, keeps referenced and custom prompts', t => {
  const { root, options, invoke, read, done, report } = fixture(t)
  write(root, 'docs/prompt.md', '# Keep\n\n[Old](../' + retired + ')\n')
  const preview = invoke([...options, '--dry-run'])
  assert.equal(preview.prompts.find(row => row.path === retired).action, 'keep')
  assert.match(preview.prompts.find(row => row.path === retired).reason, /仍有文档引用/)
  const original = read(done)
  write(root, report, '# Edited\n')
  const invalid = invoke([...options, '--apply', preview.id], 1)
  assert.match(invalid.error, /重新预览/)
  assert.equal(read(done), original)
  const collision = 'reports/archived/finished.md'
  write(root, collision, 'Human archive')
  const blocked = invoke([...options, '--dry-run'], 1)
  assert.ok(blocked.blockers.some(message => message.includes(collision)))
  assert.equal(read(collision), 'Human archive')
  assert.equal(read(done), original)
  assert.equal(invoke(['--dry-run', '--retire-prompt', retired], 2).phase, 'arguments')
})

test('legacy shared and differently named reports are archived once, exemptions survive, missing reports block writes', t => {
  const { root, invoke, read, run } = fixture(t)
  const card = (key, field, status = 'DONE') => {
    const name = 'tasks/2026-01-01-' + key + '.md'
    write(root, name, taskText({ key, status }).replace('[reports/sample.md](../reports/sample.md)', field))
    return name
  }
  const bare = card('bare', 'reports/combined.md')
  const linked = card('linked', '[共享报告](../reports/combined.md)')
  const exempt = card('exempt', '微小改动，豁免执行报告')
  const sharedWithActive = card('shared-active', 'reports/active.md')
  const missing = card('missing', 'reports/missing.md')
  write(root, 'reports/combined.md', '# Combined\n\n[Attachment](finished/evidence%20%281%29.bin)\n')
  const blocked = invoke(['--dry-run'], 1)
  assert.ok(blocked.blockers.some(message => message.includes(missing)))
  const before = gitIn(root, 'status', '--porcelain=v1')
  invoke(['--apply', blocked.id], 1)
  assert.equal(gitIn(root, 'status', '--porcelain=v1'), before)
  assert.equal(read(bare).includes('reports/combined.md'), true)
  fs.unlinkSync(path.join(root, missing))
  const preview = invoke(['--dry-run'])
  assert.equal(preview.changes.filter(row => row.path === 'reports/archived/combined.md').length, 1)
  assert.equal(preview.tasks.find(row => row.key === 'exempt').exemption, '微小改动，豁免执行报告')
  assert.equal(invoke(['--apply', preview.id]).phase, 'complete')
  for (const source of [bare, linked]) {
    const archived = 'tasks/archived/' + path.basename(source)
    assert.match(read(archived), /\(\.\.\/\.\.\/reports\/archived\/combined\.md\)/)
  }
  assert.match(read('tasks/archived/' + path.basename(exempt)), /- report: 微小改动，豁免执行报告/)
  assert.match(read('tasks/archived/' + path.basename(sharedWithActive)), /\(\.\.\/\.\.\/reports\/active\.md\)/)
  assert.ok(fs.existsSync(path.join(root, 'reports/active.md')))
  assert.match(read('reports/archived/combined.md'), /\(\.\.\/finished\/evidence%20%281%29\.bin\)/)
  const gate = run(['verify', '--json'])
  assert.equal(gate.status, 0, gate.stdout + gate.stderr)
  const repeat = invoke(['--dry-run'])
  assert.equal(repeat.changes.length, 0)
  assert.equal(invoke(['--apply', repeat.id]).phase, 'unchanged')
})

test('Multica tidy previews instruction edits, flags mixed project rules, and preserves managed content', t => {
  const { root, invoke, read, done } = fixture(t)
  const runtime = [
    '<!-- BEGIN MULTICA-RUNTIME (auto-managed; do not edit) -->',
    'Runtime instructions containing `task start` and [reference](' + done + ').',
    '<!-- END MULTICA-RUNTIME -->',
  ].join('\r\n') + '\r\n'
  const skill = '.agents/skills/project-release/SKILL.md'
  const status = '- 任务状态真源在 tasks/（Git 内），开工前先登记任务并置 `IN_PROGRESS`。'
  const mixed = '- 运行 `psycho-frame task start`，发布前再跑 `pnpm verify:release`。'
  const original = [
    '# AGENTS.md', '', runtime.trimEnd(), '',
    '文档分层与书写规则见 [docs/AGENTS.md](docs/AGENTS.md)；决策记录规则见 [decisions/README.md](decisions/README.md)；任务规则见 [tasks/README.md](tasks/README.md)。',
    '', '## 任务与并行', status, mixed,
    '- 提交信息必须包含 task_key；禁止 raw `--force` 推送，重写已推历史必须租约保护。',
    '', '[开发工作流](docs/development.md)和[发布技能](' + skill + ')。', '',
  ].join('\r\n')
  write(root, 'AGENTS.md', original)
  write(root, 'docs/development.md', [
    '# 开发工作流', '', '1. 读架构地图。', '2. 按[任务规则](../tasks/README.md)登记任务并置 `IN_PROGRESS`。',
    '3. 按[worktree 手册](cookbook/parallel-worktrees.md)隔离工作区。',
    '4. 执行 `pnpm test`。', '5. 按[报告规则](../reports/README.md)记录实际结果，同步事实与决策。',
    '6. 运行 `pnpm verify:docs`，提交信息包含 task_key，再更新任务状态。', '',
  ].join('\n'))
  write(root, skill, '# Release\n\n' + status + '\n' + mixed + '\n\n运行 `pnpm build`。\n')
  assert.equal(invoke(['--dry-run']).instructions, undefined)
  const preview = invoke(['--multica', '--dry-run'])
  assert.equal(read('AGENTS.md'), original)
  assert.ok(preview.instructions.some(row => row.path === skill && row.action === 'rewrite' && row.before === status))
  assert.deepEqual(preview.instructions.filter(row => row.action === 'review').map(row => row.before), [mixed, mixed])
  assert.ok(preview.instructions.every(row => !row.before.includes('Runtime instructions')))
  assert.match(invoke(['--apply', preview.id], 1).error, /重新预览/)
  assert.equal(invoke(['--multica', '--apply', preview.id]).phase, 'complete')
  assert.ok(read('AGENTS.md').includes(runtime))
  assert.ok(read('AGENTS.md').includes(mixed))
  assert.ok(read('AGENTS.md').includes('租约保护'))
  assert.ok(!read('AGENTS.md').includes('[tasks/README.md]'))
  assert.ok(!read('AGENTS.md').includes(status))
  assert.match(read('docs/development.md'), /回贴 Issue/)
  assert.match(read('docs/development.md'), /pnpm test/)
  assert.match(read(skill), /pnpm build/)
  const repeat = invoke(['--multica', '--dry-run'])
  assert.equal(repeat.changes.length, 0)
  assert.equal(invoke(['--multica', '--apply', repeat.id]).phase, 'unchanged')
})

test('tidy blocks unmatched runtime markers before writing', t => {
  const { root, invoke } = fixture(t)
  write(root, 'AGENTS.md', '# AGENTS.md\n\n<!-- BEGIN MULTICA-RUNTIME -->\n')
  const preview = invoke(['--multica', '--dry-run'], 1)
  assert.match(preview.blockers.join('\n'), /Multica 管理块标记不成对/)
  invoke(['--multica', '--apply', preview.id], 1)
})
