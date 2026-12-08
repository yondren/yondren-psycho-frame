import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { git, gitStateDir, multica, readWorkflow } from './workflow.mjs'

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const pointer = /^> Psycho Frame Docs: \[Multica\]\(mention:\/\/doc\/([0-9a-f-]{36})\)$/m
const hash = content => createHash('sha256').update(content).digest('hex')

export function knowledgePointer(text) {
  const id = pointer.exec(text)?.[1]
  return UUID.test(id ?? '') ? id : null
}

function sourcePath(root, name) {
  if (!/^(docs|decisions|reports|tasks)\/.+\.md$/.test(name) ||
      name.split('/').some(part => !part || part === '..' || part === '.' || part.includes('\\')) ||
      name.endsWith('/AGENTS.md') || name === 'docs/workflows.md' || /^(tasks|reports|decisions)\/README\.md$/.test(name)) {
    throw new Error('仅迁移知识层 Markdown，保留 Agent 入口和任务/报告/决策索引：' + name)
  }
  const file = path.join(root, name)
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile() || fs.statSync(file).nlink !== 1) {
    throw new Error('知识文件必须为仓库内独立普通文件：' + name)
  }
  return file
}

// Keep anchors and the lifecycle headers required by the offline Git checks. The prose lives in Docs.
function referenceText(source, id, name) {
  const lines = source.replaceAll('\r\n', '\n').split('\n')
  const link = `> Psycho Frame Docs: [Multica](mention://doc/${id})`
  const headings = []
  let fence = null
  for (const line of lines) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length && !match[2].trim()) fence = null
    } else if (match) fence = match[1]
    else if (/^#{1,6}\s+/.test(line) || /<a id="[^"]+"/.test(line)) headings.push(line)
  }
  const metadata = name.startsWith('decisions/') ? lines.filter(line => /^(Status|Archived): /.test(line))
    : name.startsWith('tasks/') ? lines.filter(line => /^- (task_key|status|created|updated|report): /.test(line)) : []
  const title = headings[0]?.startsWith('# ') ? headings.shift() : '# ' + path.basename(name, '.md')
  return [title, '', ...metadata, ...(metadata.length ? [''] : []), link, '',
    ...headings.flatMap(heading => [heading, '', '[正文](mention://doc/' + id + ')', '']), ''].join('\n')
}

function documentBody(source, name, workflow, head, ids = {}) {
  const transform = raw => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(raw)) return raw
    const [target, fragment] = raw.split('#', 2)
    let decoded
    try { decoded = decodeURIComponent(target) } catch { decoded = target }
    const normalized = path.posix.normalize(path.posix.join(path.posix.dirname(name), decoded))
    if (normalized === '..' || normalized.startsWith('../')) throw new Error('仓库外引用需先修订：' + name)
    if (Object.hasOwn(ids, normalized)) return 'mention://doc/' + ids[normalized]
    const encoded = normalized.split('/').map(encodeURIComponent).join('/')
    return 'https://' + workflow.repo + '/blob/' + head + '/' + encoded + (fragment ? '#' + fragment : '')
  }
  let fence = null
  const content = source.replaceAll('\r\n', '\n').split('\n').map(line => {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length && !match[2].trim()) fence = null
      return line
    }
    if (match) { fence = match[1]; return line }
    return line.split(/(`+[^`]*`+)/).map((part, index) => index % 2 ? part : part
      .replace(/(\]\(|^\[[^\]]+\]:\s*)(<[^>]+>|[^\s)]+)(?=\s|\)|$)/g, (_, prefix, url) => {
        const enclosed = url.startsWith('<')
        const result = transform(enclosed ? url.slice(1, -1) : url)
        return prefix + (enclosed ? '<' + result + '>' : result)
      })).join('')
  }).join('\n')
  return content + (content.endsWith('\n') ? '\n' : '\n\n') + '来源：`' + name + '` · `' + head + '`\n'
}

function folderDocs(root, target, folder) {
  const result = multica(root, target.workspace, ['doc', 'list'])
  if (!result.folders.some(row => row.id === folder && (!row.workspace_id || row.workspace_id === target.workspace))) {
    throw new Error('目标 Docs 文件夹不存在或不属于当前 workspace')
  }
  return result.docs.filter(row => row.folder_id === folder)
}

function getDoc(root, workspace, id) {
  const doc = multica(root, workspace, ['doc', 'get', id])
  if (doc.id !== id || doc.workspace_id !== workspace || typeof doc.content !== 'string') {
    throw new Error('Docs 归属或正文异常：' + id)
  }
  return doc
}

function findDoc(root, target, folder, title) {
  const matches = folderDocs(root, target, folder).filter(row => row.title === title)
  if (matches.length > 1) throw new Error('Docs 文件夹中存在重名文档：' + title)
  return matches[0] && getDoc(root, target.workspace, matches[0].id)
}

function writeDoc(root, target, folder, title, content, existing) {
  const dir = gitStateDir(root)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, 'knowledge-' + randomUUID() + '.md')
  try {
    fs.writeFileSync(file, content, { mode: 0o600, flag: 'wx' })
    const args = existing ? ['doc', 'update', existing.id, '--base-revision', String(existing.revision)]
      : ['doc', 'create', '--folder', folder, '--title', title]
    multica(root, target.workspace, [...args, '--content-file', file, '--message', 'Psycho Frame 知识迁移'])
  } finally { if (fs.existsSync(file)) fs.unlinkSync(file) }
}

export function knowledgeMigration(root, target, values) {
  const workflow = readWorkflow(root)
  const folder = values.folder
  if (!UUID.test(folder ?? '')) throw new Error('请指定目标 Docs 文件夹 UUID（--folder）')
  const names = [...new Set(values.file ?? [])].sort()
  if (!names.length) throw new Error('用 --file 指定每个待迁移的 Markdown 路径（可重复）')
  const head = git(root, ['rev-parse', 'HEAD'])
  const entries = names.map(name => {
    const file = sourcePath(root, name)
    if (!/^100(?:644|755) blob /.test(git(root, ['ls-tree', 'HEAD', '--', name]))) throw new Error('知识文件必须已提交：' + name)
    const source = git(root, ['show', 'HEAD:' + name], { raw: true })
    if (knowledgePointer(source)) throw new Error('已在 Git 中登记 Docs 引用：' + name)
    const actual = fs.readFileSync(file, 'utf8')
    const id = knowledgePointer(actual)
    if (actual !== source && (!id || actual !== referenceText(source, id, name))) throw new Error('先提交知识文件改动：' + name)
    return { name, file, source, actual, id, title: name, initial: documentBody(source, name, workflow, head) }
  })
  const plan = { workspace: target.workspace, project: target.project, folder, head,
    documents: entries.map(({ name, initial }) => ({ path: name, sha256: hash(initial) })) }
  const id = hash(JSON.stringify(plan))
  const rows = folderDocs(root, target, folder)
  if (values['dry-run']) return { ok: true, phase: 'preview', id, ...plan,
    documents: plan.documents.map(row => ({ ...row, action: rows.some(doc => doc.title === row.path) ? 'check-existing' : 'create' })) }
  if (values.apply !== id) throw new Error('迁移计划已改变，请重新预览并用 --apply <id>')
  const dir = gitStateDir(root)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const lock = path.join(dir, 'knowledge.lock')
  fs.mkdirSync(lock, { mode: 0o700 })
  try {
    const ids = Object.create(null)
    for (const entry of entries) {
      let doc = findDoc(root, target, folder, entry.title)
      if (!doc) {
        if (entry.id) throw new Error('本地引用的 Docs 已找不到：' + entry.name)
        writeDoc(root, target, folder, entry.title, entry.initial, null)
        doc = findDoc(root, target, folder, entry.title)
      }
      if (!doc || (entry.id && entry.id !== doc.id)) throw new Error('无法核对文档 ID：' + entry.name)
      ids[entry.name] = doc.id
    }
    // Verify all existing content before updating references. Never replace a person's edits.
    for (const entry of entries) {
      const doc = getDoc(root, target.workspace, ids[entry.name])
      const final = documentBody(entry.source, entry.name, workflow, head, ids)
      if (doc.content.trimEnd() !== final.trimEnd() && doc.content.trimEnd() !== entry.initial.trimEnd()) {
        throw new Error('Docs 有不同正文，需人工合并：' + entry.name)
      }
      if (doc.content.trimEnd() !== final.trimEnd()) writeDoc(root, target, folder, entry.title, final, doc)
      if (getDoc(root, target.workspace, doc.id).content.trimEnd() !== final.trimEnd()) {
        throw new Error('Docs 回读不一致：' + entry.name)
      }
    }
    // Only replace local prose once every document has been confirmed in the destination.
    for (const entry of entries) {
      const desired = referenceText(entry.source, ids[entry.name], entry.name)
      const actual = fs.readFileSync(sourcePath(root, entry.name), 'utf8')
      if (actual === desired) continue
      if (actual !== entry.actual || actual !== entry.source) throw new Error('本地文件已变更：' + entry.name)
      const temp = entry.file + '.psycho-frame-' + randomUUID()
      try {
        fs.writeFileSync(temp, desired, { flag: 'wx', mode: fs.statSync(entry.file).mode })
        fs.renameSync(temp, entry.file)
      } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp) }
    }
    return { ok: true, phase: 'complete', id, folder, documents: Object.entries(ids).map(([file, docId]) => ({ file, docId })) }
  } finally { fs.rmdirSync(lock) }
}

export function readKnowledge(root, name, workspace) {
  const file = path.resolve(root, name)
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.realpathSync(file) !== file || !fs.statSync(file).isFile()) {
    throw new Error('知识路径必须为仓库内普通文件')
  }
  const source = fs.readFileSync(file, 'utf8')
  const id = knowledgePointer(source)
  if (!id) return source
  if (!UUID.test(workspace ?? '') || (process.env.MULTICA_WORKSPACE_ID && process.env.MULTICA_WORKSPACE_ID !== workspace)) {
    throw new Error('无法确认 Docs workspace，请指定 --workspace')
  }
  return getDoc(root, workspace, id).content
}

export function createKnowledge(root, target, values) {
  const { folder, title } = values
  if (!UUID.test(folder ?? '') || !title?.trim() || !values['content-file']) {
    throw new Error('需要 --folder、--title、--content-file')
  }
  const content = fs.readFileSync(path.resolve(root, values['content-file']), 'utf8')
  if (!content.trim()) throw new Error('Docs 正文不能为空')
  let doc = findDoc(root, target, folder, title)
  if (!doc) {
    writeDoc(root, target, folder, title, content, null)
    doc = findDoc(root, target, folder, title)
  }
  if (!doc || doc.content.trimEnd() !== content.trimEnd()) throw new Error('同名 Docs 正文不同，请使用 doc edit 人工合并')
  return { ok: true, docId: doc.id, title, link: 'mention://doc/' + doc.id }
}
