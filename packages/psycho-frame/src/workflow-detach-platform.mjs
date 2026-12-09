import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { atomicWrite } from './workflow-migrate.mjs'
import { git, githubRepo, multica } from './workflow.mjs'
import { DEFAULT_STATUSES, markdownLinks, relativeLink } from './workflow-detach-plan.mjs'
import { decode, json, sha256 } from './workflow-detach-backup.mjs'
import { docLinkDestinations, docWriteBody, hasCollapsedDocLists, matchesDocBody } from './workflow-detach-docs.mjs'

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const DOC_MIGRATION_MESSAGE = 'Psycho Frame 迁移'

export function platformFor(root, values) {
  const { workspace, project, folder } = values
  if (![workspace, project, folder].every(id => UUID.test(id ?? ''))) {
    throw new Error('请指定 --workspace、--project 和 --folder UUID')
  }
  if (process.env.MULTICA_WORKSPACE_ID && process.env.MULTICA_WORKSPACE_ID !== workspace) {
    throw new Error('所选 workspace 与当前 Multica 运行上下文不一致')
  }
  const call = (...args) => multica(root, workspace, args)
  const getDoc = id => call('doc', 'get', id)
  const statusResult = call('project', 'workflow', 'get', project)
  const destination = call('project', 'get', project)
  if (destination.id !== project || destination.workspace_id !== workspace || destination.archived_at ||
      destination.status === 'archived' || statusResult.project_id !== project) {
    throw new Error('目标项目归属不符或已归档')
  }
  const rootFolder = call('doc', 'folder', 'list').find(row => row.id === folder && row.workspace_id === workspace)
  if (!rootFolder) throw new Error('请指定当前 workspace 内用于交付的 Docs 文件夹')
  const input = values['status-map'] ? JSON.parse(fs.readFileSync(values['status-map'], 'utf8')) : (values.statuses ?? {})
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !Object.hasOwn(DEFAULT_STATUSES, key))) throw new Error('状态映射需使用已知 Local 状态键')
  const statuses = { ...DEFAULT_STATUSES, ...input }
  const steps = statusResult.workflow?.steps ?? []
  const available = new Set(steps.map(step => step.status_key))
  if (Object.values(statuses).some(status => typeof status !== 'string' || !available.has(status))) {
    throw new Error('目标项目缺少映射状态，使用 --status-map 提供自定义映射')
  }
  // Issue create has no --no-start. Use a handler-free column for initial creation.
  const inert = new Set(steps.filter(step => step.handler?.type === 'none').map(step => step.status_key))
  const staging = ['backlog', 'todo', ...inert].find(status => inert.has(status))
  if (!staging) throw new Error('目标工作流需要一个无自动处理器的初始状态')
  return { workspace, project, folder, statuses, staging, inert, call, getDoc }
}

function unique(rows, filter, label) {
  const matches = rows.filter(filter)
  if (matches.length > 1) throw new Error('远端存在重复的源标识：' + label)
  return matches[0]
}

function readAfterWrite(find, write, label) {
  let failure
  try { write() } catch (error) { failure = error }
  const row = find()
  if (row) return row
  throw failure ?? new Error('写入后无法回读：' + label)
}

function issueRows(target) {
  const issues = []
  let offset = 0
  for (;;) {
    const result = target.call('issue', 'list', '--project', target.project, '--limit', '100', '--offset', String(offset))
    if (!Array.isArray(result.issues)) throw new Error('目标 Issue 列表不可读')
    issues.push(...result.issues)
    if (!result.has_more) return issues
    if (!result.issues.length) throw new Error('目标 Issue 分页不可读')
    offset += result.issues.length
  }
}

function folderReader(target, parent, title) {
  return () => unique(target.call('doc', 'folder', 'list'),
    row => row.workspace_id === target.workspace && row.parent_id === parent && row.title === title, title)
}

function documentReader(target, folder, title) {
  return () => {
    const row = unique(target.call('doc', 'list').docs, item => item.folder_id === folder && item.title === title, title)
    if (!row) return null
    const doc = target.getDoc(row.id)
    if (doc.id !== row.id || doc.workspace_id !== target.workspace || doc.folder_id !== folder) throw new Error('Docs 归属异常')
    return doc
  }
}

function sourceMarker(record, kind, identity) {
  return 'Psycho Frame source ' + sha256([record.project, record.source, kind, identity].join('\n'))
}

function redactActiveMentions(text) {
  return text.replace(/mention:\/\/((?:agent|member)\/)/gi, 'mention%3A//$1')
}

function originLink(root, record, name, raw) {
  try {
    const repo = githubRepo(git(root, ['remote', 'get-url', 'origin']))
    git(root, ['cat-file', '-e', record.head + ':' + name])
    return 'https://' + repo + '/blob/' + record.head + '/' + name.split('/').map(encodeURIComponent).join('/') +
      (raw.includes('#') ? '#' + raw.split('#').slice(1).join('#') : '')
  } catch { return null }
}

export function platformPreview(record, target) {
  const rows = record.tasks.length ? issueRows(target) : []
  const folder = folderReader(target, target.folder, namespaceFor(record))()
  const documents = folder ? target.call('doc', 'list').docs : []
  const skills = record.skills.length ? target.call('skill', 'list') : []
  return {
    tasks: record.tasks.map(task => ({
      key: task.key, path: task.path, title: task.title, status: task.status, mappedStatus: task.mappedStatus,
      dates: task.dates, reports: task.reports.map(report => report.path), attachments: task.attachments,
      action: rows.some(row => row.description?.startsWith(sourceMarker(record, 'task', task.key) + '\n')) ? 'verify-existing' : 'create',
    })),
    documents: record.docs.map(doc => ({
      path: doc.path, orphan: Boolean(doc.orphan), sha256: sha256(doc.text),
      action: documents.some(row => row.title === doc.path) ? 'verify-existing' : 'create',
    })),
    skills: [...new Set(record.skills.map(skill => skill.name))].map(name => ({
      name, action: skills.some(skill => skill.name === skillName(record, name)) ? 'verify-existing' : 'create',
    })),
  }
}

const namespaceFor = record => 'Psycho Frame ' + record.project.slice(0, 8) + ' ' + record.source.slice(0, 12)
const skillName = (record, name) => 'pf-' + record.project.slice(0, 8) + '-' + record.source.slice(0, 12) + '-' + name

function taskBody(root, record, task) {
  const render = source => redactActiveMentions(markdownLinks(source.path, source.text, (name, raw) => {
    if (task.attachments.some(entry => entry.path === name)) return '#已迁移附件'
    if (task.reports.some(report => report.path === name)) return '#历史报告-' + (task.reports.findIndex(report => report.path === name) + 1)
    if (record.mapping.docs[name]) return 'mention://doc/' + record.mapping.docs[name]
    return originLink(root, record, name, raw)
  }))
  const branches = Object.entries(record.refs).filter(([ref]) => ref === 'refs/heads/' + task.key ||
    ref.endsWith('/' + task.key)).map(([ref, sha]) => ref + ' @ ' + sha)
  const heading = [
    sourceMarker(record, 'task', task.key), '', '原任务 \`' + task.key + '\`，状态 \`' + task.status + '\`',
    '创建 ' + (task.dates.created ?? '—') + ' · 更新 ' + (task.dates.updated ?? '—'),
    '来源 \`' + task.path + '\` · \`' + record.head + '\`',
    ...(branches.length ? ['分支 ' + branches.join('、')] : []), '',
  ].join('\n')
  return heading + '\n' + render(task) + task.reports.map((report, i) =>
    '\n\n## 历史报告-' + (i + 1) + '\n\n来源 \`' + report.path + '\`\n\n' + render(report)).join('')
}

function attachmentIds(text) {
  return [...text.matchAll(/(?:attachment:\/\/|\/attachments\/)([a-f0-9-]{36})\b/gi)]
    .map(match => match[1]).filter(id => UUID.test(id))
}

function verifyAttachments(root, target, issueKey, expected, ids, scratch) {
  if (ids.size < expected.length) throw new Error('Issue 附件回读缺失：' + issueKey)
  const available = new Map()
  for (const id of ids.keys()) {
    const dir = fs.mkdtempSync(path.join(scratch, 'download-'))
    execFileSync(process.env.MULTICA_CLI_PATH || 'multica', ['--workspace-id', target.workspace,
      'attachment', 'download', id, '--output-dir', dir], { cwd: root, stdio: 'ignore', timeout: 30000 })
    const files = fs.readdirSync(dir)
    if (files.length !== 1) throw new Error('无法验证附件：' + id)
    const name = files[0]
    const hash = sha256(fs.readFileSync(path.join(dir, name)))
    available.set(name + '\n' + hash, id)
  }
  return Object.fromEntries(expected.map(({ path: name, sha256: hash }) => {
    const id = available.get(path.basename(name) + '\n' + hash)
    if (!id) throw new Error('附件字节不匹配：' + name)
    return [name, id]
  }))
}

function verifyTaskBody(actual, expected, attachments) {
  const body = expected.trimEnd()
  const ids = new Map()
  if (!attachments.length) return actual.trimEnd() === body ? ids : null
  if (!actual.startsWith(body)) return null
  // Multica appends file markers on separate lines after the submitted body.
  const suffix = actual.slice(body.length)
  if (!suffix.trim()) return ids
  if (!/^[ \t]*\r?\n/.test(suffix)) return null
  for (const line of suffix.split('\n')) {
    if (!line.trim()) continue
    const link = /^\s*(?:!file|!)?\[(?:\\.|[^\]\\])*\]\(([^)\s]+)\)\s*$/.exec(line)
    const found = link ? attachmentIds(link[1]) : []
    if (found.length !== 1) return null
    ids.set(found[0], link[1])
  }
  return ids
}

function importTasks(root, record, target, read, scratch, save) {
  const verifiedAttachments = new Map()
  const known = record.tasks.length ? issueRows(target) : []
  for (const task of record.tasks) {
    const marker = sourceMarker(record, 'task', task.key)
    const find = (rows = issueRows(target)) => unique(rows, row => row.description?.startsWith(marker + '\n'), task.key)
    const expected = taskBody(root, record, task)
    let found = find(known)
    if (record.mapping.tasks[task.key] && found?.id !== record.mapping.tasks[task.key].id) {
      throw new Error('已登记 Issue 无法从目标项目回读：' + task.key)
    }
    if (!found) {
      const file = path.join(scratch, 'issue.md')
      atomicWrite(file, expected)
      const attachments = task.attachments.flatMap(entry => {
        const dest = path.join(scratch, path.basename(entry.path))
        if (dest === file) throw new Error('附件路径与导入文件重复：' + entry.path)
        atomicWrite(dest, decode(read(entry.path)))
        return ['--attachment', dest]
      })
      const initial = target.inert.has(task.mappedStatus) ? task.mappedStatus : target.staging
      record.pendingStatuses[task.key] = initial
      save()
      found = readAfterWrite(find, () => target.call('issue', 'create', '--project', target.project,
        '--title', task.title, '--status', initial, '--description-file', file, '--allow-duplicate',
        '--pr-auto-complete', 'off', ...attachments), task.key)
    }
    const get = () => target.call('issue', 'get', found.id)
    let row = get()
    const verify = () => {
      const ids = typeof row.description === 'string' ? verifyTaskBody(row.description, expected, task.attachments) : null
      if (row.id !== found.id || row.workspace_id !== target.workspace || row.project_id !== target.project ||
          row.assignee_id || row.title !== task.title || !ids) {
        throw new Error('Issue 归属、分派或正文存在冲突：' + task.key)
      }
      return ids
    }
    let ids = verify()
    if (row.status !== task.mappedStatus && record.pendingStatuses[task.key] === row.status) {
      target.call('issue', 'update', row.id, '--status', task.mappedStatus, '--no-start')
      row = get()
      ids = verify()
    }
    if (row.status !== task.mappedStatus) throw new Error('Issue 状态回读不一致：' + task.key)
    const attachments = verifyAttachments(root, target, row.identifier, task.attachments, ids, scratch)
    for (const [name, id] of Object.entries(attachments)) {
      if (!verifiedAttachments.has(name)) verifiedAttachments.set(name, { id, url: ids.get(id) })
    }
    record.mapping.tasks[task.key] = { id: row.id, key: row.identifier, attachments }
    delete record.pendingStatuses[task.key]
    save()
  }
  return verifiedAttachments
}

function importSkills(record, target, scratch, save) {
  const names = new Set(record.skills.map(entry => entry.name))
  for (const name of names) {
    const files = record.skills.filter(entry => entry.name === name)
    const main = files.find(entry => entry.file === 'SKILL.md')
    if (!main) throw new Error('Skill 缺少 SKILL.md：' + name)
    const label = skillName(record, name)
    const asset = path.join(scratch, 'skill.md')
    const find = () => unique(target.call('skill', 'list'), row => row.name === label, label)
    const source = sourceMarker(record, 'skill', name)
    let row = find()
    if (!row) {
      atomicWrite(asset, main.text)
      row = readAfterWrite(find, () => target.call('skill', 'create', '--name', label,
        '--description', source, '--content-file', asset), label)
    }
    const get = () => target.call('skill', 'get', row.id, '--with-content')
    let skill = get()
    if (skill.id !== row.id || skill.workspace_id !== target.workspace || skill.description !== source ||
        skill.content?.trimEnd() !== main.text.trimEnd()) throw new Error('Skill 归属或正文冲突：' + name)
    for (const entry of files.filter(row => row.file !== 'SKILL.md')) {
      const existing = skill.files.find(file => file.path === entry.file)
      if (!existing) {
        atomicWrite(asset, entry.text)
        target.call('skill', 'files', 'upsert', row.id, '--path', entry.file, '--content-file', asset,
          '--base-revision', String(skill.revision))
        skill = get()
      }
      if (skill.files.find(file => file.path === entry.file)?.content !== entry.text) {
        throw new Error('Skill 文件有不同正文：' + entry.path)
      }
    }
    record.mapping.skills[name] = row.id
    save()
  }
}

function migratedDocLink(record, name) {
  if (record.mapping.docs[name]) return 'mention://doc/' + record.mapping.docs[name]
  const task = record.tasks.find(task => task.path === name || task.reports.some(report => report.path === name))
  if (task && record.mapping.tasks[task.key]) return 'mention://issue/' + record.mapping.tasks[task.key].id
  return null
}

function docBody(record, doc, resolve) {
  const body = markdownLinks(doc.path, doc.text, resolve)
  const history = record.histories[doc.path] || '未提交'
  return body.trimEnd() + '\n\n来源 \`' + doc.path + '\` · \`' + record.head + '\`\n\n' +
    sourceMarker(record, 'doc', doc.path) + '\n\nGit 历史\n\n' +
    history.split('\n').map(line => '- \`' + line + '\`').join('\n') + '\n'
}

export function previousDocBody(root, record, doc, final) {
  return docBody(record, doc, (name, raw) => (final && migratedDocLink(record, name)) || originLink(root, record, name, raw))
}

function attachmentUrl({ id, url }) {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search && !parsed.hash &&
        parsed.pathname === '/api/attachments/' + id + '/download') return parsed.href
  } catch { /* Older attachment markers have a CLI locator. */ }
  return null
}

export function finalDocuments(root, record, attachments) {
  const removed = new Map(Object.entries(record.changes).filter(([, change]) => change.after === null))
  const skills = new Map(record.skills.map(skill => [skill.path, skill]))
  const known = new Map()
  const blockers = new Set()
  const targetFor = name => {
    if (known.has(name)) return known.get(name)
    const skill = skills.get(name)
    const skillId = skill && record.mapping.skills[skill.name]
    const attachment = attachments.get(name)
    let target
    if (skillId) {
      target = { command: 'multica skill get ' + skillId + ' --with-content', detail: skill.file }
    } else if (attachment) {
      target = { url: attachmentUrl(attachment), command: 'multica attachment download ' + attachment.id }
    } else {
      const object = record.head + ':' + name
      try {
        const bytes = execFileSync('git', ['cat-file', 'blob', object], {
          cwd: root, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024,
        })
        // A Git locator must resolve to the same bytes covered by the cleanup plan.
        if (sha256(bytes) === removed.get(name).before?.sha256) {
          target = { command: "git show '" + object.replaceAll("'", "'\\''") + "'" }
        }
      } catch { /* The unresolved reference check reports the source and target. */ }
    }
    known.set(name, target)
    return target
  }
  const documents = record.docs.map(doc => {
    const previous = previousDocBody(root, record, doc, true)
    const locators = new Map()
    const links = docLinkDestinations(doc.text)
    const relativeTargets = new Set([...(links ?? [])].map(raw => relativeLink(doc.path, raw)))
    const body = docBody(record, doc, (name, raw) => {
      const migrated = migratedDocLink(record, name)
      if (migrated) return migrated
      if (!removed.has(name)) return originLink(root, record, name, raw)
      if (!relativeTargets.has(name)) return null
      const target = targetFor(name)
      if (!target) return null
      const anchor = 'psycho-frame-ref-' + sha256(name).slice(0, 12)
      locators.set(name, { ...target, anchor })
      return target.url ?? '#' + anchor
    })
    const final = locators.size ? body.trimEnd() + '\n\n## 迁移引用\n' + [...locators].map(([name, target]) =>
      '\n### ' + target.anchor + '\n\n' + JSON.stringify(name) + '\n\n~~~sh\n' + target.command + '\n~~~\n' +
      (target.detail ? '\nSkill 文件 ' + JSON.stringify(target.detail) + '\n' : '')).join('') : body
    const destinations = docLinkDestinations(final)
    if (!destinations) blockers.add('Docs 链接无法完整检查：' + doc.path)
    for (const raw of destinations ?? []) {
      const name = relativeLink(doc.path, raw)
      if (removed.has(name)) blockers.add('Docs 仍引用拟删除路径：' + doc.path + ' → ' + name)
    }
    return { path: doc.path, previous, final }
  })
  return { documents, blockers: [...blockers] }
}

function isLegacyListWrite(target, row, staged, final) {
  // Restrict recovery to the initial finalization immediately following the staged revision.
  if (row.revision !== 2 || row.version_count !== 2 || !hasCollapsedDocLists(row.content, final)) return false
  const version = number => target.call('doc', 'history', row.id, '--version', String(number))
  const failed = version(2)
  if (failed.doc_id !== row.id || failed.number !== 2 || failed.action !== 'edit' ||
      failed.message !== DOC_MIGRATION_MESSAGE || failed.content !== row.content ||
      failed.author_id !== row.updated_by_id || failed.author_type !== row.updated_by_type ||
      failed.contributors?.length !== 1 || failed.contributors[0].id !== failed.author_id ||
      failed.contributors[0].type !== failed.author_type) return false
  const initial = version(1)
  return initial.doc_id === row.id && initial.number === 1 && initial.action === 'create' &&
    initial.message === DOC_MIGRATION_MESSAGE && matchesDocBody(initial.content, staged)
}

export function finalizeDoc(target, scratch, find, id, { path: name, final, previous }, staged) {
  const row = find()
  const conflict = () => new Error('Docs 正文回读不一致：' + name)
  if (row?.id !== id) throw conflict()
  if (matchesDocBody(row.content, final)) return
  const body = docWriteBody(final)
  const stagedBody = staged()
  if (!matchesDocBody(row.content, previous) && !matchesDocBody(row.content, stagedBody) &&
      (body === final || final !== previous || !isLegacyListWrite(target, row, stagedBody, final))) throw conflict()

  const next = path.join(scratch, 'doc.md')
  atomicWrite(next, body)
  const message = ['--message', DOC_MIGRATION_MESSAGE]
  if (final !== previous || body !== final) {
    // Match the verified live Markdown exactly so a concurrent change within it stops the edit.
    const old = path.join(scratch, 'doc-before.md')
    atomicWrite(old, row.content)
    target.call('doc', 'edit', id, '--old-file', old, '--new-file', next, ...message)
  } else {
    target.call('doc', 'update', id, '--base-revision', String(row.revision), '--content-file', next, ...message)
  }
  const after = find()
  if (after?.id !== id || !matchesDocBody(after.content, final)) throw conflict()
}

export function migratePlatform(root, record, target, read, scratch, save) {
  const namespace = namespaceFor(record)
  const findFolder = folderReader(target, target.folder, namespace)
  const top = findFolder() ?? readAfterWrite(findFolder, () => target.call('doc', 'folder', 'create',
    '--title', namespace, '--parent', target.folder), namespace)
  const local = path.join(scratch, 'doc.md')
  const write = (args, body) => {
    atomicWrite(local, body)
    target.call('doc', ...args, '--content-file', local, '--message', DOC_MIGRATION_MESSAGE)
  }
  const folders = new Map([['.', top.id]])
  function folderFor(name) {
    if (folders.has(name)) return folders.get(name)
    const parent = folderFor(path.posix.dirname(name))
    const title = path.posix.basename(name)
    const find = folderReader(target, parent, title)
    const row = find() ?? readAfterWrite(find, () => target.call('doc', 'folder', 'create',
      '--title', title, '--parent', parent), title)
    folders.set(name, row.id)
    return row.id
  }
  const inputs = record.docs.map(doc => ({ ...doc, folder: folderFor(path.posix.dirname(doc.path)) }))
  const findDoc = doc => documentReader(target, doc.folder, doc.path)
  for (const doc of inputs) {
    const find = findDoc(doc)
    const row = find() ?? readAfterWrite(find, () => write(['create', '--folder', doc.folder, '--title', doc.path],
      previousDocBody(root, record, doc, false)), doc.path)
    if ((record.mapping.docs[doc.path] && row.id !== record.mapping.docs[doc.path]) ||
        !row.content?.includes(sourceMarker(record, 'doc', doc.path))) throw new Error('Docs 源标识冲突：' + doc.path)
    record.mapping.docs[doc.path] = row.id
    save()
  }

  const attachments = importTasks(root, record, target, read, scratch, save)
  importSkills(record, target, scratch, save)
  const { documents, blockers } = finalDocuments(root, record, attachments)
  if (blockers.length) throw new Error(blockers.join('\n'))
  for (const [i, doc] of inputs.entries()) {
    finalizeDoc(target, scratch, findDoc(doc), record.mapping.docs[doc.path], documents[i],
      () => previousDocBody(root, record, doc, false))
  }

  const title = '迁移索引与项目工作流'
  const marker = sourceMarker(record, 'index', record.source)
  const config = Object.fromEntries(Object.entries(record.config)
    .filter(([key]) => ['workMode', 'destroyChecks', 'workflow', 'decisionClasses', 'taskStatuses', 'budgets'].includes(key)))
  const context = [
    '# 迁移索引与项目工作流', '', marker, '', '目标 Multica 项目 \`' + record.project + '\`。从该项目的 Issue 和平台 checkout 开工。',
    '使用 Issue 记录需求、过程和验证。通过下方 Docs 与 Skills 读取规划、工程化、知识维护和 PR 规则。',
    '', '## 旧工作模式及验证入口', '', '~~~json', json(config).trimEnd(), '~~~', '',
    '## 任务', ...Object.entries(record.mapping.tasks).map(([key, row]) => '- [' + key + ' · ' + row.key + '](mention://issue/' + row.id + ')'),
    '', '## 知识', ...Object.entries(record.mapping.docs).map(([name, id]) => '- [' + name + '](mention://doc/' + id + ')'),
    '', '## Skills', ...Object.keys(record.mapping.skills).map(name => '- \`' + skillName(record, name) + '\`'),
    '', '## Git', '源分支 \`' + record.branch + '\` · \`' + record.head + '\`',
    ...Object.entries(record.refs).map(([ref, sha]) => '- \`' + ref + '\` · \`' + sha + '\`'), '',
  ].join('\n')
  const find = documentReader(target, top.id, title)
  const index = find() ?? readAfterWrite(find, () => write(['create', '--folder', top.id, '--title', title], context), title)
  if (!matchesDocBody(index.content, context)) throw new Error('项目迁移索引已经发生变更')
  record.mapping.index = index.id
  save()
}
