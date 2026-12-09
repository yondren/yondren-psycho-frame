import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { gitFixture, gitIn, taskText, tempDir, write } from './helpers.mjs'
import { describe } from '../src/workflow-detach-backup.mjs'
import { docWriteBody, hasCollapsedDocLists, matchesDocBody } from '../src/workflow-detach-docs.mjs'
import { previousDocBody } from '../src/workflow-detach-platform.mjs'

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const mockSource = fileURLToPath(new URL('./fixtures/multica-transfer.mjs', import.meta.url))
const workspace = '10000000-0000-0000-0000-000000000001'
const project = '10000000-0000-0000-0000-000000000002'
const folder = '10000000-0000-0000-0000-000000000003'

function setup(t, version, { fileMarkers = false, normalizeDecisionDoc = false, fail = 'issue create before write' } = {}) {
  const root = fs.realpathSync(gitFixture())
  const temp = fs.realpathSync(tempDir())
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(temp, { recursive: true, force: true })
  })
  const mock = path.join(temp, 'multica')
  fs.writeFileSync(mock, '#!/bin/sh\nexec "$PF_DETACH_NODE" "$PF_DETACH_FIXTURE" "$@"\n', { mode: 0o755 })
  const state = path.join(temp, 'platform.json')
  fs.writeFileSync(state, JSON.stringify({ project, workspace, folders: [{ id: folder, workspace_id: workspace }],
    issues: [], docs: [], skills: [], attachments: {}, fileMarkers, normalizeDecisionDoc, fail }))

  const backup = path.join(temp, 'backups')
  const standard = ['workflow', 'migrate', '--detach', '--json', '--backup-dir', backup]
  const options = ['--to', 'multica', '--workspace', workspace, '--project', project, '--folder', folder,
    '--keep', 'docs/business.md']
  const legacyBase = version === '0.6.0' ? process.env.PF_DETACH_LEGACY_060 : process.env.PF_DETACH_LEGACY_070
  if (legacyBase) {
    const oldFiles = fs.readdirSync(path.join(legacyBase, 'template'), { withFileTypes: true })
    for (const file of oldFiles) {
      fs.cpSync(path.join(legacyBase, 'template', file.name),
        path.join(root, file.name === 'gitignore' ? '.gitignore' : file.name), { recursive: true })
    }
    options.push('--from-template', path.join(legacyBase, 'template'))
  }
  const originalConfig = JSON.parse(fs.readFileSync(path.join(root, '.psycho-frame.json'), 'utf8'))
  if (version === '0.6.0') {
    delete originalConfig.workflow
    delete originalConfig.templateVersion
  } else {
    originalConfig.workflow = { mode: 'multica', schemaVersion: 1, repo: 'github.com/sample/consumer',
      baseBranch: 'main', issuePrefix: 'MIG' }
    originalConfig.templateVersion = version
  }
  const cfg = write(root, '.psycho-frame.json', JSON.stringify(originalConfig))
  fs.chmodSync(cfg, 0o640)
  write(root, '.agents/skills/fixture/SKILL.md', '---\nname: fixture\ndescription: Test preset\n---\n# Fixture\n')
  write(root, 'docs/business.md', '# Build input\n')
  write(root, 'docs/a.md', '# Design\n\nRead [B](b.md).\n')
  write(root, 'docs/b.md', '# Details\n\n[Historical task](../tasks/2026-01-01-blocked.md)\n')
  write(root, 'reports/orphan.md', '# Unassociated report\n')
  write(root, 'app.js', 'console.log("business executable")\n')
  const statuses = { ready: 'NOT_STARTED', active: 'IN_PROGRESS', blocked: 'BLOCKED', deferred: 'DEFERRED', done: 'DONE' }
  for (const [key, status] of Object.entries(statuses)) {
    write(root, 'tasks/2026-01-01-' + key + '.md', taskText({ key, status, report: '../reports/' + key + '.md' }) +
      '\n- reason: preserve justification for ' + status + '\n')
    write(root, 'reports/' + key + '.md', '# Report\n\nHistory for ' + key + '\n' +
      (key === 'blocked' ? '\n[Evidence](blocked/result.bin)\n' : ''))
  }
  write(root, 'reports/blocked/result.bin', Buffer.from([0, 1, 2, 255]))
  const pkgFile = path.join(root, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'))
  pkg.scripts.test = 'node app.js'
  fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n')
  write(root, 'pnpm-lock.yaml', 'lockfileVersion: \'9.0\'\n\nimporters:\n\n  .:\n    devDependencies:\n' +
    '      yondren-psycho-frame:\n        specifier: 0.8.0-rc.0\n        version: 0.8.0-rc.0\n\npackages:\n\n' +
    '  yondren-psycho-frame@0.8.0-rc.0:\n    resolution: {integrity: sha512-sample}\n\nsnapshots:\n\n  yondren-psycho-frame@0.8.0-rc.0: {}\n')
  write(root, '.github/workflows/business.yml', 'name: business test\n')
  gitIn(root, 'add', '-A')
  gitIn(root, 'commit', '-qm', 'legacy source')
  gitIn(root, 'branch', 'blocked')
  write(root, 'uncommitted.txt', 'business work in progress\n')

  const run = (args, cwd = root, entry = cli) => spawnSync(process.execPath, [entry, ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, MULTICA_CLI_PATH: mock, MULTICA_WORKSPACE_ID: workspace,
      PF_DETACH_NODE: process.execPath, PF_DETACH_FIXTURE: mockSource,
      PF_DETACH_MOCK_STATE: state, PSYCHO_FRAME_NO_UPDATE_CHECK: '1' },
  })
  const invoke = (args, code, entry) => {
    const result = run([...standard, ...args], root, entry)
    assert.equal(result.status, code, result.stdout + result.stderr)
    assert.equal(result.stderr, '')
    return JSON.parse(result.stdout)
  }
  return { root, state, backup, options, invoke, run }
}

for (const version of ['0.6.0', '0.7.0-rc.0']) {
  test('complete migration, restart and recovery from ' + version, t => {
    const { root, state, backup, options, invoke, run } = setup(t, version)
    const platformBefore = fs.readFileSync(state, 'utf8')
    const gitBefore = gitIn(root, 'status', '--porcelain=v1')
    const previousCli = process.env.PF_DETACH_080_CLI
    const preview = invoke([...options, '--dry-run'], 0, previousCli)
    assert.equal(invoke([...options, '--dry-run'], 0).id, preview.id)
    assert.equal(fs.existsSync(backup), false)
    assert.equal(gitIn(root, 'status', '--porcelain=v1'), gitBefore)
    assert.equal(fs.readFileSync(state, 'utf8'), platformBefore)
    assert.equal(preview.tasks.length, 5)
    assert.equal(preview.documents.find(row => row.path === 'reports/orphan.md').orphan, true)
    assert.deepEqual(preview.tasks.find(task => task.key === 'blocked').attachments.map(entry => entry.path),
      ['reports/blocked/result.bin'])

    const failed = invoke([...options, '--apply', preview.id], 1, previousCli)
    assert.equal(failed.phase, 'backed-up')
    assert.ok(fs.existsSync(path.join(root, '.psycho-frame.json')))
    const complete = invoke(['--resume', preview.id], 0)
    assert.equal(complete.phase, 'complete')
    assert.equal(invoke([...options, '--apply', preview.id], 0).phase, 'unchanged')
    const platform = JSON.parse(fs.readFileSync(state))
    assert.equal(platform.issues.length, 5)
    assert.deepEqual(platform.issues.map(row => row.status).sort(), ['backlog', 'blocked', 'done', 'in_progress', 'todo'])
    assert.equal(platform.issues.every(row => !row.assignee_id), true)
    assert.match(platform.issues.find(row => row.status === 'blocked').description, /preserve justification for BLOCKED/)
    assert.match(platform.issues.find(row => row.status === 'blocked').description, /History for blocked/)
    assert.match(platform.docs.find(row => row.title === 'docs/a.md').content, /mention:\/\/doc\//)
    assert.match(platform.docs.find(row => row.title === 'docs/b.md').content, /mention:\/\/issue\//)
    assert.ok(platform.skills.length)
    assert.ok(complete.mapping.tasks.blocked.attachments['reports/blocked/result.bin'])
    for (const name of ['.psycho-frame.json', 'AGENTS.md', 'tasks', 'reports', 'decisions', '.agents', '.github/workflows/ci.yml']) {
      assert.equal(fs.existsSync(path.join(root, name)), false, name)
    }
    assert.ok(fs.existsSync(path.join(root, 'docs/business.md')))
    assert.equal(run(['task', 'start', 'fresh-task']).status, 1)
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'), /yondren-psycho-frame/)
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'), /^(?:packages|snapshots):/m)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).scripts, { test: 'node app.js' })
    assert.ok(fs.existsSync(path.join(root, '.github/workflows/business.yml')))
    if (version === '0.6.0') {
      const readopted = path.join(path.dirname(backup), 'readopted')
      fs.cpSync(root, readopted, { recursive: true, filter: file => file !== path.join(root, '.git') })
      gitIn(readopted, 'init', '--initial-branch=main')
      gitIn(readopted, 'config', 'user.name', 'migration test')
      gitIn(readopted, 'config', 'user.email', 'migration@example.com')
      assert.equal(run(['adopt', '.'], readopted).status, 0)
      gitIn(readopted, 'add', '-A')
      gitIn(readopted, 'commit', '-qm', 're-adopt local')
      const started = run(['task', 'start', 'fresh-task'], readopted)
      assert.equal(started.status, 0, started.stdout + started.stderr)
      assert.equal(run(['task', 'check', '--json'], readopted).status, 0)
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(backup, preview.id, 'manifest.json')))
    assert.ok(manifest.files['uncommitted.txt'])
    assert.equal(manifest.files['.psycho-frame.json'].mode, 0o640)

    write(root, 'package.json', '{"operator":true}\n')
    assert.match(invoke(['--rollback', preview.id], 1).error, /package\.json/)
    assert.ok(fs.existsSync(path.join(root, 'uncommitted.txt')))
    fs.writeFileSync(path.join(root, 'package.json'), Buffer.from(JSON.parse(fs.readFileSync(
      path.join(backup, preview.id, 'migration.json'))).changes['package.json'].entry.data, 'base64'))
    assert.equal(invoke(['--rollback', preview.id], 0).phase, 'rolled-back')
    assert.equal(gitIn(root, 'status', '--porcelain=v1'), gitBefore)
    assert.equal(fs.statSync(path.join(root, '.psycho-frame.json')).mode & 0o777, 0o640)
    assert.equal(JSON.parse(fs.readFileSync(state)).issues.length, 5)
    const conflict = invoke([...options, '--archive-done', '--dry-run'], 1)
    assert.ok(conflict.blockers.includes('拟归档任务已有迁移 Issue，请沿用原计划：done'))
  })
}

test('detach verifies Multica file markers and resumes with the original Issue, Docs and attachment', t => {
  const previousCli = process.env.PF_DETACH_RC1_CLI
  const { root, state, options, invoke } = setup(t, '0.6.0', {
    fileMarkers: true,
    fail: previousCli ? null : 'attachment download corrupt once',
  })
  const attachmentPath = 'reports/blocked/results.json'
  fs.renameSync(path.join(root, 'reports/blocked/result.bin'), path.join(root, attachmentPath))
  write(root, attachmentPath, '{"result":"passed"}\n')
  write(root, 'reports/blocked.md', '# Report\n\n[Evidence](blocked/results.json)\n')

  const preview = invoke([...options, '--dry-run'], 0, previousCli)
  const failed = invoke([...options, '--apply', preview.id], 1, previousCli)
  assert.equal(failed.phase, 'backed-up')
  assert.match(failed.error, previousCli ? /Issue 归属、分派或正文存在冲突：blocked/
    : /附件字节不匹配：reports\/blocked\/results\.json/)
  const existing = JSON.parse(fs.readFileSync(state, 'utf8'))
  const issue = existing.issues.find(row => row.status === 'blocked')
  assert.ok(Object.keys(failed.mapping.docs).length)
  assert.equal(failed.mapping.tasks.blocked, undefined)
  const [attachmentId] = Object.keys(existing.attachments)
  assert.ok(attachmentId)
  const marker = '!file[results.json](https://multica.ai/api/attachments/' + attachmentId + '/download)'
  assert.ok(issue.description.endsWith('\n\n' + marker))

  const writePlatform = value => fs.writeFileSync(state, JSON.stringify(value))
  const changed = structuredClone(existing)
  const changedIssue = changed.issues.find(row => row.id === issue.id)
  changedIssue.description = changedIssue.description.replace('# Report', '# Edited report')
  writePlatform(changed)
  const resume = ['--resume', preview.id]
  assert.match(invoke(resume, 1).error, /Issue 归属、分派或正文存在冲突：blocked/)

  changedIssue.description = issue.description.slice(0, -marker.length).trimEnd() + marker
  writePlatform(changed)
  assert.match(invoke(resume, 1).error, /Issue 归属、分派或正文存在冲突：blocked/)

  changedIssue.description = issue.description
  changed.attachments[attachmentId].data = Buffer.from('{"result":"changed"}\n').toString('base64')
  writePlatform(changed)
  assert.match(invoke(resume, 1).error, /附件字节不匹配：reports\/blocked\/results\.json/)
  assert.ok(fs.existsSync(path.join(root, attachmentPath)))

  writePlatform(existing)
  const complete = invoke(resume, 0)
  assert.equal(complete.phase, 'complete')
  assert.deepEqual(complete.mapping.docs, failed.mapping.docs)
  assert.equal(complete.mapping.tasks.blocked.id, issue.id)
  assert.deepEqual(complete.mapping.tasks.blocked.attachments, { [attachmentPath]: attachmentId })
  const platform = JSON.parse(fs.readFileSync(state, 'utf8'))
  assert.equal(platform.issues.length, preview.tasks.length)
  assert.equal(platform.docs.length, preview.documents.length + 1)
  assert.deepEqual(platform.attachments, existing.attachments)
  assert.equal(fs.existsSync(path.join(root, attachmentPath)), false)
})

test('Docs verifier accepts equivalent escaping in ordinary Markdown text', () => {
  assert.equal(matchesDocBody('A &gt; B', 'A > B'), true)
  assert.equal(matchesDocBody('`A`&gt;`B`', '`A`>`B`'), true)
  assert.equal(matchesDocBody('&gt; Quote', '> Quote'), false)
  assert.equal(matchesDocBody('[link][ref]\n\n[ref]: /two', '[link][ref]\n\n[ref]: /one'), false)
  assert.equal(matchesDocBody('~~~\na &gt; b\n~~~', '~~~\na > b\n~~~'), false)
})

test('Docs verifier accepts equivalent ordered list continuation indentation', () => {
  assert.equal(matchesDocBody('1. First\n continuation\n2. Second\n next',
    '1. First\n   continuation\n2. Second\n   next'), true)
  assert.equal(matchesDocBody('1. First\n2. Second', '1. First\n   2. Second'), false)
})

test('Cookbook readback can omit list paragraph wrappers only', () => {
  const loose = '- A\n\n- B [recipe](/original)\n  - Nested\n'
  const tight = '- A\n- B [recipe](/original)\n  - Nested'
  assert.equal(matchesDocBody(tight, loose), true)
  for (const changed of [tight.replace('- A\n', ''), tight.replace('/original', '/other'),
    tight.replace('  - Nested', '- Nested'), tight.replace('\n  - Nested', '\n\n  More text\n  - Nested')]) {
    assert.equal(matchesDocBody(changed, loose), false)
  }
  assert.equal(matchesDocBody('- A\n  Continue\n- B', '- A\n\n  Continue\n\n- B'), false)
})

test('detach resumes staged and old final Docs by ID and rewrites references to removed paths', t => {
  const previousCli = process.env.PF_DETACH_RC4_CLI
  const { root, state, backup, options, invoke } = setup(t, '0.6.0', { fileMarkers: true,
    fail: previousCli ? null : 'cookbook update after write' })
  const cookbook = 'docs/cookbook/README.md'
  const attachment = 'reports/blocked/result.bin'
  const pathOnDisk = write(root, cookbook, '# Cookbook\n\n- First entry [recipe](../a.md)\n\n- Second entry\n')
  write(root, 'docs/a.md', '# Design\n\n[Recipe](b.md), [Skill][skill], [evidence](../' + attachment + '),\n' +
    '[configuration](../.psycho-frame.json).\n\n[skill]: ../.agents/skills/fixture/SKILL.md\n')
  gitIn(root, 'add', '-A')
  gitIn(root, 'commit', '-qm', 'cookbook repro')
  options.push('--remove', cookbook)
  const readState = () => JSON.parse(fs.readFileSync(state))
  const initial = readState()
  initial.normalizeCookbook = true
  initial.rejectAppend = true
  fs.writeFileSync(state, JSON.stringify(initial))
  const preview = invoke([...options, '--dry-run'], 0, previousCli)
  const failed = invoke([...options, '--apply', preview.id], 1, previousCli)
  assert.equal(failed.phase, 'backed-up')
  if (previousCli) assert.equal(failed.error, 'Docs 正文回读不一致：' + cookbook)
  assert.ok(fs.existsSync(pathOnDisk))
  const before = readState()
  const resume = ['--resume', preview.id]
  const plan = path.join(backup, preview.id, 'migration.json')
  if (!previousCli) {
    // Recreate the legacy final body for default CI, including the same Docs ID.
    const legacy = before.docs.find(doc => doc.title === 'docs/a.md')
    const record = JSON.parse(fs.readFileSync(plan))
    legacy.content = previousDocBody(root, record, record.docs.find(doc => doc.path === legacy.title), true)
  }
  const oldFinal = before.docs.find(doc => doc.title === 'docs/a.md')
  assert.match(oldFinal.content, /mention:\/\/doc\//)
  assert.match(oldFinal.content, /\.psycho-frame\.json\)/)
  const concurrent = structuredClone(before)
  concurrent.concurrentDoc = { title: 'docs/a.md', before: '# Design', after: '# Design — human edit' }
  fs.writeFileSync(state, JSON.stringify(concurrent))
  const rejected = invoke(resume, 1)
  assert.equal(rejected.phase, 'backed-up')
  const edited = readState().docs.find(doc => doc.id === oldFinal.id)
  assert.equal(edited.revision, oldFinal.revision + 1)
  assert.match(edited.content, /# Design — human edit/)
  assert.doesNotMatch(edited.content, /## 迁移引用/)
  assert.ok(fs.existsSync(pathOnDisk))

  fs.writeFileSync(state, JSON.stringify(before))
  const completed = invoke(resume, 0)
  assert.equal(completed.id, preview.id)
  assert.equal(completed.phase, 'complete')
  assert.equal(JSON.parse(fs.readFileSync(plan)).phase, 'complete')
  const after = readState()
  const updated = after.docs.find(doc => doc.title === 'docs/a.md')
  assert.equal(updated.id, oldFinal.id)
  assert.equal(updated.revision, oldFinal.revision + 1)
  assert.ok(updated.content.includes('multica skill get ' + completed.mapping.skills.fixture + ' --with-content'))
  assert.equal(updated.content.split('\n## 迁移引用\n').length, 2)
  assert.ok(updated.content.includes('https://multica.ai/api/attachments/' +
    completed.mapping.tasks.blocked.attachments[attachment] + '/download'))
  assert.match(updated.content, /git show '[a-f0-9]{40}:\.psycho-frame\.json'/)
  assert.deepEqual(completed.mapping.docs, failed.mapping.docs)
  assert.deepEqual(after.issues, before.issues)
  assert.deepEqual(after.skills, before.skills)
  assert.deepEqual(after.attachments, before.attachments)
  assert.equal(after.docs.length, before.docs.length + 1)
  assert.equal(fs.existsSync(pathOnDisk), false)
  assert.equal(invoke(resume, 0).phase, 'unchanged')
})

test('detach aggregates unresolved final Docs links and keeps files intact', t => {
  const { root, options, invoke } = setup(t, '0.6.0', { fail: null })
  const config = path.join(root, '.psycho-frame.json')
  const before = fs.readFileSync(config, 'utf8')
  const sourceA = '<a href="../.psycho-frame.json">Settings</a>\n'
  const sourceB = '[settings][config]\n\n[config]:\n  ../.psycho-frame.json\n'
  const a = write(root, 'docs/a.md', sourceA)
  const b = write(root, 'docs/b.md', sourceB)
  const preview = invoke([...options, '--dry-run'], 0)
  const result = invoke([...options, '--apply', preview.id], 1)
  assert.equal(result.phase, 'backed-up')
  assert.deepEqual(result.error.split('\n').sort(), ['a', 'b'].map(name =>
    'Docs 仍引用拟删除路径：docs/' + name + '.md → .psycho-frame.json'))
  assert.equal(fs.readFileSync(config, 'utf8'), before)
  assert.equal(fs.readFileSync(a, 'utf8'), sourceA)
  assert.equal(fs.readFileSync(b, 'utf8'), sourceB)
})

test('Docs readback accepts platform autolinks with the original text and destination', () => {
  const table = cell => '| Source |\n| --- |\n| ' + cell + ' |\n'
  const url = 'https://example.com/?a=1&b=2'
  const plain = table('["' + url + '"]')
  const linked = table('["[' + url + '](' + url + ')"]')
  assert.ok(matchesDocBody(linked, plain))
  assert.equal(matchesDocBody(linked.replace('b=2)', 'b=3)'), plain), false)
  assert.equal(matchesDocBody(plain, linked), false)
})

test('detach repairs a verified legacy list collapse on the original Doc and preserves edits', t => {
  const { root, state, backup, options, invoke } = setup(t, '0.6.0')
  const title = 'reports/orphan.md'
  const report = write(root, title, ' ### First\n\n 1. One\n 2. Two\n\n ' +
    'See [details](../docs/b.md).\n\n ### Second\n\n 1. Three\n')
  gitIn(root, 'add', '-A')
  gitIn(root, 'commit', '-qm', 'report list boundaries')
  const preview = invoke([...options, '--dry-run'], 0)
  const interrupted = invoke([...options, '--apply', preview.id], 1)
  assert.equal(interrupted.phase, 'backed-up')
  const resume = ['--resume', preview.id]
  const readState = () => JSON.parse(fs.readFileSync(state))
  const saveState = next => fs.writeFileSync(state, JSON.stringify(next))
  const before = readState()
  const record = JSON.parse(fs.readFileSync(path.join(backup, preview.id, 'migration.json')))
  const input = record.docs.find(doc => doc.path === title)
  const row = before.docs.find(doc => doc.title === title)
  const id = row.id
  const staged = row.content
  const final = previousDocBody(root, record, input, true)
  const collapsed = final.replace(/^ (?=\S)/gm, '')
    .replace('\n\nSee', '\n\n   See').replace('\n\n### Second', '\n   ### Second').replace('\n1. Three', '\n3. Three')
  assert.equal(matchesDocBody(collapsed, final), false)
  assert.notEqual(docWriteBody(final), final)
  assert.ok(hasCollapsedDocLists(collapsed, final))
  const author = { id: workspace, type: 'agent' }
  Object.assign(row, { content: collapsed, revision: 2, version_count: 2, updated_by_id: author.id, updated_by_type: author.type })
  const message = 'Psycho Frame 迁移'
  before.docHistory = { [id]: {
    1: { doc_id: id, number: 1, action: 'create', message, content: staged },
    2: { doc_id: id, number: 2, action: 'edit', message, content: collapsed,
      author_id: author.id, author_type: author.type, contributors: [author] },
  } }

  const edited = structuredClone(before)
  const changedLink = collapsed.replace('mention://doc/', 'mention://issue/')
  edited.docs.find(doc => doc.id === id).content = changedLink
  edited.docHistory[id][2].content = changedLink
  saveState(edited)
  assert.match(invoke(resume, 1).error, /Docs 正文回读不一致/)
  const afterRefusal = readState()
  assert.equal(afterRefusal.docs.find(doc => doc.id === id).content, changedLink)
  // Keep the Issue and Skill imports that the original plan recorded before Docs finalization.
  Object.assign(afterRefusal.docs.find(doc => doc.id === id), row)
  afterRefusal.docHistory = before.docHistory

  const race = structuredClone(afterRefusal)
  race.concurrentDoc = { title, before: '### First', after: '### First — human edit' }
  saveState(race)
  const rejected = invoke(resume, 1)
  assert.equal(rejected.phase, 'backed-up')
  assert.match(rejected.error, /Multica doc edit/)
  assert.match(readState().docs.find(doc => doc.id === id).content, /human edit/)
  assert.ok(fs.existsSync(report))

  saveState(afterRefusal)
  const complete = invoke(resume, 0)
  assert.equal(complete.id, preview.id)
  assert.equal(complete.mapping.docs[title], id)
  const recovered = readState().docs.find(doc => doc.id === id)
  assert.equal(recovered.revision, 3)
  assert.match(recovered.content, /^### First/m)
  assert.ok(matchesDocBody(recovered.content, final))
  assert.equal(invoke(resume, 0).phase, 'unchanged')
  assert.deepEqual(readState().docs.find(doc => doc.id === id), recovered)
})

test('detach resumes after equivalent Docs formatting and rejects content or structural loss before cleanup', t => {
  const previousCli = process.env.PF_DETACH_RC2_CLI
  const { root, state, options, invoke } = setup(t, '0.7.0-rc.0', {
    fileMarkers: true,
    normalizeDecisionDoc: true,
    fail: previousCli ? null : 'decision update after write',
  })
  // Reduced from the observed final readback of decisions/README.md.
  const source = '# Decisions\n\n- First [doc](../docs/a.md)\n' +
    '  Continuation one\n  Continuation two\n\n- Second [doc](../docs/b.md)\n' +
    '  Continuation three\n  - Nested item\n\n- Third item\n\n' +
    'Required body. A > B\n\n1. One\n   Extra detail\n2. Two\n   Another detail\n\n' +
    '~~~python\nif score > 0:\n    print("nested")\n\nprint("done")\n~~~\n'
  const sourceFile = write(root, 'decisions/README.md', source)
  options.push('--remove', 'decisions/README.md')
  const before = gitIn(root, 'status', '--porcelain=v1')
  const preview = invoke([...options, '--dry-run'], 0, previousCli)
  const failed = invoke([...options, '--apply', preview.id], 1, previousCli)
  assert.equal(failed.phase, 'backed-up')
  if (previousCli) assert.equal(failed.error, 'Docs 正文回读不一致：decisions/README.md')
  const existing = JSON.parse(fs.readFileSync(state))
  const doc = existing.docs.find(row => row.title === 'decisions/README.md')
  assert.equal(doc.revision, 2)
  assert.match(doc.content, /\nContinuation one\nContinuation two\n- Second/)
  assert.match(doc.content, /\nContinuation three\n  - Nested item/)
  assert.match(doc.content, /A &gt; B\n\n1\. One\n Extra detail/)
  assert.match(doc.content, /\(mention:\/\/doc\//)
  assert.ok(failed.mapping.tasks.blocked.attachments['reports/blocked/result.bin'])
  assert.equal(existing.docs.length, preview.documents.length)

  const resume = ['--resume', preview.id]
  const regressions = [
    ['missing body', doc.content.replace('Required body. A &gt; B\n\n', '')],
    ['changed link target', doc.content.replace('mention://doc/', 'mention://issue/')],
    ['flattened child', doc.content.replace('  - Nested item', '- Nested item')],
    ['new paragraph break', doc.content.replace('\nContinuation two', '\n\nContinuation two')],
    ['lost code indentation', doc.content.replace('    print', 'print')],
    ['lost blank line in code', doc.content.replace('\n\nprint("done")', '\nprint("done")')],
    ['changed code entity', doc.content.replace('if score > 0', 'if score &gt; 0')],
  ]
  for (const [label, content] of regressions) {
    assert.notEqual(content, doc.content, label)
    const platform = structuredClone(existing)
    platform.docs.find(row => row.id === doc.id).content = content
    fs.writeFileSync(state, JSON.stringify(platform))
    const rejected = invoke(resume, 1)
    assert.equal(rejected.error, 'Docs 正文回读不一致：decisions/README.md', label)
    assert.equal(rejected.phase, 'backed-up', label)
    assert.equal(fs.readFileSync(sourceFile, 'utf8'), source, label)
    assert.equal(gitIn(root, 'status', '--porcelain=v1'), before, label)
  }

  fs.writeFileSync(state, JSON.stringify(existing))
  const complete = invoke(resume, 0)
  assert.equal(complete.id, preview.id)
  assert.equal(complete.phase, 'complete')
  for (const kind of ['docs', 'tasks', 'skills']) assert.deepEqual(complete.mapping[kind], failed.mapping[kind])
  const platform = JSON.parse(fs.readFileSync(state))
  assert.deepEqual(platform.issues, existing.issues)
  assert.deepEqual(platform.attachments, existing.attachments)
  assert.deepEqual(platform.docs.filter(row => row.id !== complete.mapping.index).map(row => row.id),
    existing.docs.map(row => row.id))
  assert.deepEqual(platform.docs.find(row => row.id === doc.id), doc)
  assert.equal(fs.existsSync(sourceFile), false)
  assert.equal(invoke(resume, 0).phase, 'unchanged')
})

test('detach keeps nonempty pnpm mappings separated by blank lines', t => {
  const { root, backup, options, invoke } = setup(t, '0.6.0')
  const unrelated = `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      '@playwright/test':
        specifier: 1.55.0
        version: 1.55.0

packages:

  '@playwright/test@1.55.0':
    resolution: {integrity: sha512-business}

snapshots:

  '@playwright/test@1.55.0': {}
`
  const framework = [
    `      yondren-psycho-frame:\n        specifier: 0.3.1\n        version: 0.3.1\n`,
    `  yondren-psycho-frame@0.3.1:\n    resolution: {integrity: sha512-framework}\n`,
    `  yondren-psycho-frame@0.3.1: {}\n`,
  ]
  const lockfile = unrelated.replace('\npackages:', framework[0] + '\npackages:')
    .replace('\nsnapshots:', framework[1] + '\nsnapshots:') + framework[2]
  const lock = write(root, 'pnpm-lock.yaml', lockfile)
  const manifest = path.join(root, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))
  pkg.devDependencies = { 'yondren-psycho-frame': '0.3.1', '@playwright/test': '1.55.0' }
  fs.writeFileSync(manifest, JSON.stringify(pkg, null, 2) + '\n')

  const preview = invoke([...options, '--dry-run'], 0)
  assert.equal(invoke([...options, '--apply', preview.id], 1).phase, 'backed-up')
  const journalPath = path.join(backup, preview.id, 'migration.json')
  const journal = fs.readFileSync(journalPath, 'utf8')
  const previous = JSON.parse(journal)
  const lockChange = previous.changes['pnpm-lock.yaml']
  lockChange.entry.data = Buffer.from(unrelated.replace(/^(?:packages|snapshots):\n/gm, '')).toString('base64')
  lockChange.after = describe(lockChange.entry)
  fs.writeFileSync(journalPath, JSON.stringify(previous))
  assert.match(invoke(['--resume', preview.id], 1).error, /pnpm 清理计划/)
  assert.equal(fs.readFileSync(lock, 'utf8'), lockfile)
  fs.writeFileSync(journalPath, journal)
  assert.equal(invoke(['--resume', preview.id], 0).phase, 'complete')
  assert.equal(fs.readFileSync(lock, 'utf8'), unrelated)
  assert.deepEqual(JSON.parse(fs.readFileSync(manifest, 'utf8')).devDependencies, { '@playwright/test': '1.55.0' })
})

test('retained AGENTS.md links block apply and resume before deleting the target', t => {
  const { root, state, backup, options, invoke } = setup(t, '0.6.0')
  const target = write(root, 'docs/qa-business.md', '# Business reference\n')
  options.push('--keep', 'AGENTS.md')
  const pointing = '# Retained instructions\n\n[Business reference](docs/qa-business.md)\n'
  const unlinked = '# Retained instructions\n'
  const blocker = '保留文件仍引用拟删除路径：AGENTS.md → docs/qa-business.md'
  write(root, 'AGENTS.md', pointing)
  const before = fs.readFileSync(state, 'utf8')

  const blocked = invoke([...options, '--dry-run'], 1)
  assert.deepEqual(blocked.blockers, [blocker])
  assert.equal(invoke([...options, '--apply', blocked.id], 1).error, blocker)
  assert.equal(fs.existsSync(path.join(backup, blocked.id)), false)
  assert.equal(fs.readFileSync(state, 'utf8'), before)
  assert.equal(fs.readFileSync(target, 'utf8'), '# Business reference\n')

  write(root, 'AGENTS.md', unlinked)
  const preview = invoke([...options, '--dry-run'], 0)
  assert.equal(invoke([...options, '--apply', preview.id], 1).phase, 'backed-up')
  const backedUp = fs.readFileSync(state, 'utf8')
  write(root, 'AGENTS.md', pointing)
  assert.equal(invoke(['--resume', preview.id], 1).error, blocker)
  assert.equal(fs.readFileSync(state, 'utf8'), backedUp)
  assert.equal(fs.readFileSync(target, 'utf8'), '# Business reference\n')

  write(root, 'AGENTS.md', unlinked)
  assert.equal(invoke(['--resume', preview.id], 0).phase, 'complete')
  assert.equal(fs.existsSync(target), false)
})

test('detach help aliases and invalid arguments are side-effect free', t => {
  const { run, state, invoke } = setup(t, '0.6.0')
  const before = fs.readFileSync(state, 'utf8')
  const help = run(['help', 'workflow'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /--detach/)
  assert.match(help.stdout, /--archive-done/)
  assert.match(help.stdout, /archive-download/)
  for (const args of [['workflow', '--help'], ['workflow', 'migrate', '--help'], ['workflow', 'migrate', '-h']]) {
    assert.equal(run(args).stdout, help.stdout)
  }
  for (const args of [['--dry-run'], ['--apply'], ['--unknown'], ['--resume', ''], ['--resume', 'x', '--archive-done']]) {
    assert.equal(invoke(args, 2).phase, 'arguments')
  }
  assert.equal(fs.readFileSync(state, 'utf8'), before)
})

test('archive-done routes mapped statuses, resolves cross-task links and resumes without duplicates', t => {
  const { root, state, options, invoke, run } = setup(t, '0.7.0-rc.0', {
    fileMarkers: true, fail: 'issue edit after write',
  })
  const readPlatform = () => JSON.parse(fs.readFileSync(state))
  const writePlatform = value => fs.writeFileSync(state, JSON.stringify(value))
  const binary = Buffer.alloc(49_200, 0xe3)
  const attachment = 'reports/done/file.bin'
  write(root, attachment, binary)
  write(root, 'reports/done.md', '# Report\n\n[File](done/file.bin) and [Ready](../tasks/2026-01-01-ready.md).\n')
  write(root, 'reports/blocked.md', '# Report\n\n[Evidence](blocked/result.bin) and [Archived report](done.md).\n')
  fs.appendFileSync(path.join(root, 'tasks/2026-01-01-ready.md'), '\n[Archived task](2026-01-01-done.md).\n')
  fs.appendFileSync(path.join(root, 'tasks/2026-01-01-done.md'), '\n[From card](../reports/done/file.bin).\n')
  const statusMap = write(path.dirname(state), 'statuses.json', '{"DEFERRED":"done"}')
  const args = [...options, '--status-map', statusMap, '--archive-done']
  const original = fs.readFileSync(state, 'utf8')
  const preview = invoke([...args, '--dry-run'], 0)
  assert.equal(fs.readFileSync(state, 'utf8'), original)
  assert.deepEqual(preview.taskCounts, { issues: 3, archivedDocs: 2 })
  assert.deepEqual(preview.tasks.filter(task => task.destination === 'doc').map(task => task.key), ['deferred', 'done'])
  assert.deepEqual(preview.tasks.find(task => task.key === 'done').attachments.map(item => item.path), [attachment])
  assert.notEqual(invoke([...options, '--status-map', statusMap, '--dry-run'], 0).id, preview.id)
  assert.equal(invoke([...options, '--status-map', statusMap, '--apply', preview.id], 1).phase, 'migrate')

  const failed = invoke([...args, '--apply', preview.id], 1)
  assert.equal(failed.phase, 'backed-up')
  assert.match(failed.error, /issue edit-description/)
  const interrupted = readPlatform()
  assert.equal(interrupted.issues.length, 3)
  assert.ok(fs.existsSync(path.join(root, attachment)))
  const docId = failed.mapping.archivedTasks.done.id
  const manifestId = failed.mapping.archivedTasks.done.attachments[attachment]
  assert.ok(manifestId)
  assert.equal(invoke([...options, '--apply', preview.id], 1).phase, 'migrate')

  const corrupted = structuredClone(interrupted)
  const chunk = corrupted.docs.find(row => row.content.includes('"index":1'))
  chunk.content = chunk.content.replace(/"data":"./, '"data":"Z')
  writePlatform(corrupted)
  const output = path.join(path.dirname(state), 'restored.bin')
  const download = () => run(['workflow', 'archive-download', manifestId, '--output', output, '--json'])
  assert.match(JSON.parse(download().stdout).error, /摘要或分片不匹配/)
  assert.equal(fs.existsSync(output), false)
  assert.match(invoke(['--resume', preview.id], 1).error, /归档附件 Docs 正文冲突/)
  assert.ok(fs.existsSync(path.join(root, attachment)))

  const edited = structuredClone(interrupted)
  const firstIssue = edited.issues[0]
  firstIssue.description = firstIssue.description.replace('# Report', '# Human edit')
  writePlatform(edited)
  assert.match(invoke(['--resume', preview.id], 1).error, /Issue 归属、分派或正文存在冲突/)
  assert.equal(readPlatform().issues[0].description, firstIssue.description)
  writePlatform(interrupted)
  const resumed = invoke(['--resume', preview.id], 0)
  assert.equal(resumed.phase, 'complete')
  assert.deepEqual(resumed.mapping.tasks, failed.mapping.tasks)
  assert.deepEqual(resumed.mapping.archivedTasks, failed.mapping.archivedTasks)
  const platform = readPlatform()
  assert.equal(platform.issues.length, 3)
  assert.equal(platform.docs.length, interrupted.docs.length + 1)
  const archived = platform.docs.find(row => row.id === docId)
  assert.equal(archived.title, 'done')
  assert.ok(archived.content.includes('preserve justification for DONE'))
  assert.ok(archived.content.includes('[Ready](mention://issue/' + resumed.mapping.tasks.ready.id + ')'))
  assert.ok(archived.content.includes('[File](mention://doc/' + manifestId + ')'))
  assert.ok(archived.content.includes('[From card](mention://doc/' + manifestId + ')'))
  assert.ok(platform.issues.find(issue => issue.id === resumed.mapping.tasks.ready.id)
    .description.includes('[Archived task](mention://doc/' + docId + ')'))
  assert.ok(platform.issues.find(issue => issue.id === resumed.mapping.tasks.blocked.id)
    .description.includes('[Archived report](mention://doc/' + docId + ')'))
  assert.ok(platform.docs.find(row => row.id === resumed.mapping.index).content.includes('[done](mention://doc/' + docId + ')'))
  assert.equal(fs.existsSync(path.join(root, attachment)), false)
  const restored = download()
  assert.equal(restored.status, 0, restored.stdout + restored.stderr)
  assert.deepEqual(fs.readFileSync(output), binary)
  assert.match(JSON.parse(download().stdout).error, /EEXIST/)
  assert.equal(invoke(['--resume', preview.id], 0).phase, 'unchanged')
  assert.deepEqual(readPlatform(), platform)
})

test('archive-done can archive every task when no Issue status allows inert creation', t => {
  const { root, state, options, invoke } = setup(t, '0.6.0', { fail: null })
  const platform = JSON.parse(fs.readFileSync(state))
  platform.activeStatuses = true
  fs.writeFileSync(state, JSON.stringify(platform))
  const mapping = Object.fromEntries(['NOT_STARTED', 'IN_PROGRESS', 'BLOCKED', 'DEFERRED'].map(status => [status, 'done']))
  const statusMap = write(path.dirname(state), 'statuses.json', JSON.stringify(mapping))
  const args = [...options, '--status-map', statusMap, '--archive-done']
  const preview = invoke([...args, '--dry-run'], 0)
  assert.deepEqual(preview.taskCounts, { issues: 0, archivedDocs: 5 })
  const complete = invoke([...args, '--apply', preview.id], 0)
  assert.equal(complete.phase, 'complete')
  assert.deepEqual(complete.mapping.tasks, {})
  assert.equal(Object.keys(complete.mapping.archivedTasks).length, 5)
  assert.ok(complete.mapping.archivedTasks.blocked.attachments['reports/blocked/result.bin'])
  assert.equal(JSON.parse(fs.readFileSync(state)).issues.length, 0)
  assert.equal(fs.existsSync(path.join(root, '.psycho-frame.json')), false)
})
