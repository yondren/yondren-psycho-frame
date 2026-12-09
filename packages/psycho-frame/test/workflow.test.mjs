import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { gitFixture, tempDir, gitIn, write, taskText, decisionText } from './helpers.mjs'

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const repo = 'github.com/example/fixture'
const workflow = { schemaVersion: 1, mode: 'multica', repo, baseBranch: 'main', issuePrefix: 'TEAM' }
const workspace = '11111111-1111-4111-8111-111111111111'
const project = '22222222-2222-4222-8222-222222222222'
const resourceId = '33333333-3333-4333-8333-333333333333'
const issue = '44444444-4444-4444-8444-444444444444'
const folder = '55555555-5555-4555-8555-555555555555'
const configFile = '.psycho-frame.json'
const decision = 'decisions/implemented/testing/2026-12-08-workflow.md'
const params = ['--repo', repo, '--base-branch', 'main', '--issue-prefix', 'TEAM', '--workspace', workspace, '--project', project]

function run(root, args, env = {}, script = cli) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, PSYCHO_FRAME_NO_UPDATE_CHECK: '1', ...env },
  })
}

function result(process, status = 0) {
  assert.equal(process.status, status, process.stdout + process.stderr)
  return JSON.parse(process.stdout)
}

function configure(root, workflowValue) {
  const cfg = JSON.parse(fs.readFileSync(path.join(root, configFile), 'utf8'))
  cfg.workflow = workflowValue
  write(root, configFile, JSON.stringify(cfg, null, 2) + '\n')
}

function record(root, text) {
  gitIn(root, 'add', '-A')
  gitIn(root, 'commit', '-qm', text)
  return gitIn(root, 'rev-parse', 'HEAD')
}

function migrationFixture(t, { resources = true, fromRelease = false } = {}) {
  const outer = fs.realpathSync(tempDir())
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }))
  const root = path.join(outer, 'consumer')
  const remote = path.join(outer, 'remote.git')
  const legacy = fromRelease && process.env.PF_LEGACY_PACKAGE
  if (legacy) {
    const init = run(outer, ['init', root], {}, path.join(legacy, 'src/cli.mjs'))
    assert.equal(init.status, 0, init.stderr)
  } else {
    const init = run(outer, ['init', root])
    assert.equal(init.status, 0, init.stderr)
    configure(root, undefined)
  }
  const cfg = JSON.parse(fs.readFileSync(path.join(root, configFile), 'utf8'))
  cfg.destroyChecks = ['node --version']
  write(root, configFile, JSON.stringify(cfg, null, 2) + '\n')
  gitIn(root, 'init', '-q', '-b', 'main')
  gitIn(root, 'config', 'user.email', 'test@example.com')
  gitIn(root, 'config', 'user.name', 'test')
  record(root, 'initial fixture')
  gitIn(root, 'clone', '--quiet', '--bare', root, remote)
  gitIn(root, 'remote', 'add', 'origin', 'https://' + repo)
  gitIn(root, 'checkout', '-qb', 'migrate')

  const state = path.join(outer, 'resources.json')
  const resource = {
    id: resourceId, project_id: project, workspace_id: workspace,
    resource_type: 'github_repo', resource_ref: { url: 'https://' + repo },
  }
  const initialRows = resources ? [resource] : []
  fs.writeFileSync(state, JSON.stringify(initialRows))
  const docState = path.join(outer, 'docs.json')
  fs.writeFileSync(docState, '[]')
  const adapter = write(outer, 'multica-fixture', '#!/usr/bin/env node\n' + [
    "const fs = require('node:fs')",
    'const state = ' + JSON.stringify(state),
    'const docState = ' + JSON.stringify(docState),
    'const folder = ' + JSON.stringify(folder),
    'const resource = ' + JSON.stringify(resource),
    'const ws = ' + JSON.stringify({ id: workspace, issue_prefix: 'TEAM' }),
    'const project = ' + JSON.stringify({ id: project, workspace_id: workspace }),
    'const issue = ' + JSON.stringify({ id: issue, identifier: 'TEAM-42', project_id: project, workspace_id: workspace }),
    "const [, , flag, id, group, action, sub] = process.argv",
    "if (flag !== '--workspace-id' || id !== ws.id) process.exit(1)",
    "if (group === 'workspace') console.log(JSON.stringify(ws))",
    "else if (group === 'issue') console.log(JSON.stringify(issue))",
    "else if (group === 'project' && action === 'get') console.log(JSON.stringify(project))",
    "else if (group === 'project' && action === 'resource' && sub === 'list') console.log(fs.readFileSync(state, 'utf8'))",
    "else if (group === 'project' && action === 'resource' && sub === 'add') {",
    "  if (process.env.PF_FAIL_BEFORE_WRITE) process.exit(1)",
    "  const current = JSON.parse(fs.readFileSync(state))",
    "  fs.writeFileSync(state, JSON.stringify([...current, resource]))",
    "  if (process.env.PF_LOST_RESOURCE_RESPONSE) process.exit(1)",
    "  console.log(JSON.stringify(resource))",
    "} else if (group === 'doc') {",
    "  const docs = JSON.parse(fs.readFileSync(docState, 'utf8'))",
    "  const args = process.argv.slice(6)",
    "  const val = flag => args[args.indexOf(flag) + 1]",
    "  if (action === 'list') console.log(JSON.stringify({ folders: [{ id: folder, workspace_id: ws.id }], docs }))",
    "  else if (action === 'get') console.log(JSON.stringify(docs.find(doc => doc.id === sub)))",
    "  else if (action === 'create') {",
    "    const doc = { id: require('node:crypto').randomUUID(), folder_id: folder, workspace_id: ws.id, title: val('--title'), revision: 1, content: fs.readFileSync(val('--content-file'), 'utf8') }",
    "    docs.push(doc); fs.writeFileSync(docState, JSON.stringify(docs))",
    "    if (process.env.PF_LOST_DOC_RESPONSE) process.exit(1)",
    "    console.log(JSON.stringify(doc))",
    "  } else if (action === 'update') {",
    "    const doc = docs.find(row => row.id === sub)",
    "    if (doc.revision !== Number(val('--base-revision'))) process.exit(1)",
    "    doc.content = fs.readFileSync(val('--content-file'), 'utf8'); doc.revision++",
    "    fs.writeFileSync(docState, JSON.stringify(docs)); console.log(JSON.stringify(doc))",
    "  } else process.exit(2)",
    "} else process.exit(2)",
  ].join('\n') + '\n')
  fs.chmodSync(adapter, 0o755)
  const gitAdapter = write(outer, 'git', '#!/usr/bin/env node\n' + [
    "const { spawnSync } = require('node:child_process')",
    'const env = { ...process.env, PATH: ' + JSON.stringify(process.env.PATH) + ' }',
    'const args = process.argv.slice(2)',
    "if (args.includes('ls-remote')) {",
    '  const at = args.indexOf(' + JSON.stringify('https://' + repo) + ')',
    '  if (at >= 0) args[at] = ' + JSON.stringify(remote),
    '}',
    "const out = spawnSync('git', args, { stdio: 'inherit', env })",
    "process.exit(out.status ?? 1)",
  ].join('\n') + '\n')
  fs.chmodSync(gitAdapter, 0o755)
  const env = { MULTICA_CLI_PATH: adapter, MULTICA_WORKSPACE_ID: workspace, PATH: outer + path.delimiter + process.env.PATH }
  const migrate = ['workflow', 'migrate', '--json', '--to', 'multica', ...params, ...(legacy
    ? ['--from-template', path.join(legacy, 'template')] : [])]
  return { root, outer, env, legacy, state, docState, migrate }
}

function snapshot(root, state) {
  const files = gitIn(root, 'ls-files').split('\n').map(name => [
    name, fs.readFileSync(path.join(root, name)).toString('base64'),
  ])
  return {
    files, staged: gitIn(root, 'ls-files', '--stage'), refs: gitIn(root, 'show-ref'),
    gitConfig: fs.readFileSync(path.join(root, '.git', 'config'), 'utf8'),
    resources: fs.readFileSync(state, 'utf8'),
  }
}

test('legacy task lifecycle, preview isolation, custom files, apply, repeat and rollback', t => {
  const { root, outer, env, legacy, state, migrate } = migrationFixture(t, { fromRelease: true })
  assert.equal(result(run(root, ['workflow', 'show'])).workflow.mode, 'local')
  const oldCli = legacy ? path.join(legacy, 'src/cli.mjs') : cli
  const task = run(root, ['task', 'start', 'legacy-proof', '--title', 'Legacy proof'], env, oldCli)
  assert.equal(task.status, 0, task.stderr)
  assert.equal(run(root, ['task', 'check'], env, oldCli).status, 0)
  assert.match(result(run(root, [...migrate, '--dry-run'], env), 1).blockers.join('\n'), /worktree/)
  const worktree = path.join(root, '.worktrees', 'legacy-proof')
  write(worktree, decision, decisionText())
  record(worktree, 'legacy changes [legacy-proof]')
  const base = gitIn(root, 'rev-parse', 'main')
  assert.equal(run(worktree, ['mode', 'set', 'destroy=on'], env, oldCli).status, 0)
  assert.equal(run(worktree, ['verify', '--base', base], env, oldCli).status, 0)
  gitIn(worktree, 'restore', '--', configFile)
  const worktreeState = gitIn(worktree, 'status', '--porcelain', '--untracked-files=all')
  assert.equal(worktreeState, '')
  gitIn(root, 'worktree', 'remove', fs.realpathSync(worktree))
  gitIn(root, 'merge', '--ff-only', 'legacy-proof')

  const taskFiles = gitIn(root, 'ls-files', 'tasks').split('\n').filter(name => name.endsWith('-legacy-proof.md'))
  for (const file of taskFiles) fs.unlinkSync(path.join(root, file))
  const card = taskText({ key: 'legacy-proof', status: 'DONE', report: '../reports/legacy-proof.md' })
  write(root, 'tasks/2026-01-01-legacy-proof.md', card)
  write(root, 'README.md', '# 自定义 README\n')
  write(root, 'docs/my-guide.md', '# 我的文档\n')
  write(root, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n")
  write(root, 'docs/cookbook/submit-pr.md', '# 自定义 PR 流程\n')
  record(root, 'finish legacy handoff [legacy-proof]')
  assert.equal(run(root, ['verify', '--ci', '--base', base], env, oldCli).status, 0)
  const pendingTask = 'tasks/2026-01-01-pending.md'
  write(root, pendingTask, taskText({ key: 'pending', status: 'NOT_STARTED', report: '../reports/pending.md' }))
  write(root, 'reports/pending.md', '# 等待交接\n')
  record(root, 'record next task [legacy-proof]')
  assert.match(result(run(root, [...migrate, '--dry-run'], env), 1).blockers.join('\n'), /任务去向 pending/)
  const handoff = write(outer, 'handoff.json', JSON.stringify({ pending: 'TEAM-42' }))
  const options = [...migrate, '--keep', 'docs/cookbook/submit-pr.md', '--handoff', handoff]
  const before = snapshot(root, state)
  const preview = result(run(root, [...options, '--dry-run'], env))
  assert.equal(preview.plannedResource, 'reuse')
  assert.equal(preview.dispositions.pending, 'TEAM-42')
  assert.equal(preview.id, result(run(root, [...options, '--dry-run'], env)).id)
  assert.equal(fs.existsSync(path.join(root, '.git', 'psycho-frame')), false)
  assert.deepEqual(snapshot(root, state), before)
  assert.equal(result(run(root, [...options, '--apply', preview.id], env)).phase, 'complete')
  assert.equal(result(run(root, [...options, '--apply', preview.id], env)).phase, 'unchanged')
  assert.equal(result(run(root, ['doctor', '--multica', '--issue', issue, '--json'], env)).target.issueKey, 'TEAM-42')
  assert.equal(run(root, ['task', 'check'], env).status, 1)
  assert.equal(fs.readFileSync(path.join(root, 'docs/cookbook/submit-pr.md'), 'utf8'), '# 自定义 PR 流程\n')
  assert.equal(result(run(root, ['workflow', 'migrate', '--rollback', preview.id, '--json'], env)).phase, 'rolled-back')
  assert.deepEqual(snapshot(root, state), before)
  assert.equal(run(root, ['verify', '--ci', '--base', base], env, oldCli).status, 0)
  t.diagnostic('旧仓快照与回滚结果一致，预览两次生成同一计划，Git 引用、索引、配置和平台夹具资源完全相同。' +
    (legacy ? '使用已发布的 0.6.0 tarball。' : '使用无 workflow 字段的兼容夹具。'))
})

test('wrong target, interrupted platform write, resume and repeated apply', t => {
  const { root, env, state, migrate } = migrationFixture(t, { resources: false })
  const before = snapshot(root, state)
  assert.match(result(run(root, [...migrate, '--project', workspace, '--dry-run'], env), 1).error, /project/)
  assert.match(result(run(root, [...migrate, '--repo', 'github.com/example/wrong', '--add-repo-resource', '--dry-run'], env), 1).error, /Git remote/)
  assert.match(result(run(root, [...migrate, '--base-branch', 'missing', '--add-repo-resource', '--dry-run'], env), 1).error, /基线分支/)
  assert.deepEqual(snapshot(root, state), before)
  const options = [...migrate, '--add-repo-resource']
  const plan = result(run(root, [...options, '--dry-run'], env))
  assert.equal(plan.plannedResource, 'add')
  const failed = result(run(root, [...options, '--apply', plan.id], { ...env, PF_LOST_RESOURCE_RESPONSE: '1' }), 1)
  assert.equal(failed.resourceWriteAttempted, true)
  assert.equal(result(run(root, ['workflow', 'show'])).workflow.mode, 'local')
  assert.equal(JSON.parse(fs.readFileSync(state)).length, 1)
  assert.equal(result(run(root, ['workflow', 'migrate', '--resume', plan.id, '--json'], env)).phase, 'complete')
  assert.equal(result(run(root, [...options, '--apply', plan.id], env)).phase, 'unchanged')
  assert.equal(JSON.parse(fs.readFileSync(state)).length, 1)
  assert.equal(result(run(root, ['workflow', 'migrate', '--rollback', plan.id, '--json'], env)).phase, 'rolled-back')
  assert.deepEqual({ ...snapshot(root, state), resources: before.resources }, before)
  assert.equal(JSON.parse(fs.readFileSync(state)).length, 1)
})

test('GitHub event gates enforce transition, title and trailers on PR and push', t => {
  const root = gitFixture()
  const outside = tempDir()
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  })
  const base = gitIn(root, 'rev-parse', 'HEAD')
  gitIn(root, 'checkout', '-qb', 'change')
  configure(root, workflow)
  write(root, decision, decisionText())
  write(root, 'tasks/2026-01-01-sample.md', taskText())
  write(root, 'reports/sample.md', '# 报告\n')
  const head = record(root, 'transition [sample]\n\nIssue-Key: TEAM-42')
  gitIn(root, 'checkout', '-q', 'main')
  gitIn(root, 'merge', '--no-ff', '-qm', 'merge result', 'change')
  const checkout = gitIn(root, 'rev-parse', 'HEAD')
  const event = path.join(outside, 'event.json')
  const repository = { full_name: 'example/fixture' }
  function gate(type, payload, status = 0) {
    fs.writeFileSync(event, JSON.stringify({ repository, ...payload }))
    return result(run(root, ['verify', '--ci', '--json', '--event', type, '--event-file', event], {
      MULTICA_CLI_PATH: '/unavailable', MULTICA_WORKSPACE_ID: '',
    }), status)
  }
  const pull_request = { title: 'TEAM-42: transition', base: { sha: base, ref: 'main' }, head: { sha: head } }
  gate('pull_request', { pull_request })
  assert.match(gate('pull_request', { pull_request: { ...pull_request, title: 'TEAM-41: wrong' } }, 1).errors.join('\n'), /Issue-Key/)
  assert.match(gate('pull_request', { pull_request: { ...pull_request, title: 'OTHER-42: wrong' } }, 1).errors.join('\n'), /PR 标题/)
  assert.match(gate('pull_request', { pull_request: { ...pull_request, head: { sha: checkout } } }, 1).errors.join('\n'), /当前 PR head/)
  gate('push', { ref: 'refs/heads/main', before: base, after: checkout })
  write(root, decision, decisionText({ title: '更新决策' }))
  const invalid = record(root, 'duplicate trailer\n\nIssue-Key: TEAM-42\nIssue-Key: TEAM-44')
  assert.match(gate('push', { ref: 'refs/heads/main', before: checkout, after: invalid }, 1).errors.join('\n'), /恰好一个/)
  assert.match(gate('push', { ref: 'refs/heads/main', before: '0'.repeat(40), after: invalid }, 1).errors.join('\n'), /Issue-Key/)
})


test('Multica knowledge moves prose once, preserves entry links and resumes after unknown write result', t => {
  const { root, env, docState } = migrationFixture(t)
  configure(root, workflow)
  const first = 'docs/example.md'
  const second = 'docs/example-guide.md'
  const content = '# Example\n\n[Guide](example-guide.md#guide)\n\nKeep this project knowledge.\n'
  write(root, first, content)
  write(root, second, '# Guide\n\n[Example](example.md)\n')
  write(root, decision, decisionText())
  record(root, 'add example knowledge')
  const cmd = ['workflow', 'knowledge', 'migrate', '--workspace', workspace, '--project', project, '--issue', issue, '--folder', folder, '--file', first, '--file', second, '--file', decision]
  const plan = result(run(root, [...cmd, '--dry-run'], env))
  assert.equal(JSON.parse(fs.readFileSync(docState, 'utf8')).length, 0)
  assert.equal(fs.readFileSync(path.join(root, first), 'utf8'), content)
  assert.equal(run(root, [...cmd, '--apply', plan.id], { ...env, PF_LOST_DOC_RESPONSE: '1' }).status, 1)
  assert.equal(fs.readFileSync(path.join(root, first), 'utf8'), content)
  assert.equal(JSON.parse(fs.readFileSync(docState, 'utf8')).length, 1)
  const completed = result(run(root, [...cmd, '--apply', plan.id], env))
  const ids = Object.fromEntries(completed.documents.map(row => [row.file, row.docId]))
  assert.equal(JSON.parse(fs.readFileSync(docState, 'utf8')).length, 3)
  assert.match(fs.readFileSync(path.join(root, first), 'utf8'), new RegExp(ids[first]))
  assert.doesNotMatch(fs.readFileSync(path.join(root, first), 'utf8'), /Keep this project knowledge/)
  const loaded = run(root, ['workflow', 'knowledge', 'read', first], env)
  assert.equal(loaded.status, 0, loaded.stderr)
  assert.match(loaded.stdout, new RegExp('mention://doc/' + ids[second]))
  assert.match(loaded.stdout, /Keep this project knowledge/)
  assert.equal(run(root, ['verify'], env).status, 0)
  const before = fs.readFileSync(docState, 'utf8')
  assert.deepEqual(result(run(root, [...cmd, '--apply', plan.id], env)).documents, completed.documents)
  assert.equal(fs.readFileSync(docState, 'utf8'), before)
  const edited = JSON.parse(before)
  edited.find(doc => doc.id === ids[first]).content += '\nHuman edit.\n'
  fs.writeFileSync(docState, JSON.stringify(edited))
  assert.equal(run(root, [...cmd, '--apply', plan.id], env).status, 1)
  assert.equal(fs.readFileSync(docState, 'utf8'), JSON.stringify(edited))
  const draft = write(root, '.local/draft.md', '# New knowledge\n\nDirectly in Docs.\n')
  const create = ['workflow', 'knowledge', 'create', '--workspace', workspace, '--project', project, '--issue', issue, '--folder', folder, '--title', 'New knowledge', '--content-file', draft]
  const created = result(run(root, create, env))
  assert.equal(result(run(root, create, env)).docId, created.docId)
  assert.equal(JSON.parse(fs.readFileSync(docState, 'utf8')).length, 4)
})
