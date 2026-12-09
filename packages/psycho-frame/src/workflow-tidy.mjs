import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { git, gitStateDir } from './workflow.mjs'
import { readConfig } from './work-mode.mjs'
import { isFrameworkRepo } from './init.mjs'
import { isLinkedWorktree, listWorktrees, readTaskCards, TASK_KEY_RE } from './worktree.mjs'
import { snapshot, restoreExpected } from './workflow-migrate.mjs'
import { json, sha256, decode, describe } from './workflow-detach-backup.mjs'
import { docLinkDestinations } from './workflow-detach-docs.mjs'
import MarkdownIt from './vendor/markdown-it.cjs'
import { taskReport } from './task-report.mjs'
import { editOutsideRuntime, tidyInstructions } from './workflow-tidy-instructions.mjs'

const markdown = new MarkdownIt({ html: true, maxNesting: 100 })
const posix = path.posix
const promptPath = /^\.agents\/skills\/[a-zA-Z0-9_-]+\/SKILL\.md$/

function targetOf(source, raw) {
  if (!raw || /^(?:[a-z][a-z0-9+.-]*:|\/|#|\?)/i.test(raw)) return null
  const file = raw.split(/[?#]/, 1)[0]
  try { return posix.normalize(posix.join(posix.dirname(source), decodeURIComponent(file).replace(/\/$/, ''))) }
  catch { return null }
}

function rebasedLink(source, destination, raw, moves) {
  const target = targetOf(source, raw)
  if (!target) return raw
  const next = moves.get(target) ?? target
  if (source === destination && target === next) return raw
  if (posix.dirname(source) === posix.dirname(destination) && target === next) return raw
  const relative = posix.relative(posix.dirname(destination), next) || '.'
  const file = relative.split('/').map(segment => encodeURIComponent(segment).replace(/[()]/g, char =>
    '%' + char.charCodeAt(0).toString(16).toUpperCase())).join('/')
  return file + (raw.split(/[?#]/, 1)[0].endsWith('/') ? '/' : '') + raw.slice(raw.split(/[?#]/, 1)[0].length)
}

function rewriteHtml(text, replace) {
  return text.replace(/(\b(?:href|src)\s*=\s*)(["'])([^"']+)\2/gi,
    (match, prefix, quote, raw) => prefix + quote + replace(raw) + quote)
}

function rewriteDestinations(text, replace) {
  let result = '', offset = 0
  for (const match of text.matchAll(/\]\([ \t]*|^ {0,3}\[[^\]]+\]:[ \t]*/g)) {
    const start = match.index + match[0].length
    if (start < offset) continue
    const parsed = markdown.helpers.parseLinkDestination(text, start, text.length)
    if (!parsed.ok) continue
    const raw = text.slice(start, parsed.pos)
    const angle = raw.startsWith('<')
    const value = angle ? raw.slice(1, -1) : raw
    const next = replace(value)
    result += text.slice(offset, start) + (angle ? '<' + next + '>' : next)
    offset = parsed.pos
  }
  return rewriteHtml(result + text.slice(offset), replace)
}

function linkStructure(body, transform, transformHtml = value => value) {
  const env = {}
  const project = tokens => tokens.map(({ type, tag, nesting, attrs, info, children, content }) => ({
    type, tag, nesting, info,
    attrs: attrs?.map(([key, value]) => [key, ['href', 'src'].includes(key) ? transform(value) : value]),
    content: children ? project(children) : ['html_inline', 'html_block'].includes(type) ? transformHtml(content) : content,
  }))
  return {
    tokens: project(markdown.parse(body, env)),
    references: Object.entries(env.references ?? {}).map(([key, { href, title }]) => [key, transform(href), title]),
  }
}

// Source spans stay intact. Verify parsed destinations after rewriting so an unsupported
// Markdown construct cannot quietly retain a relative link to a moved path.
function rewriteLinks(source, destination, body, moves) {
  const before = docLinkDestinations(body)
  if (!before) throw new Error('Markdown 链接无法完整分析：' + source)
  const transform = raw => rebasedLink(source, destination, raw, moves)
  const wanted = new Set([...before].map(transform))
  if (isDeepStrictEqual(before, wanted)) return body
  const protectedLines = new Set()
  for (const token of markdown.parse(body, {})) {
    if (['fence', 'code_block'].includes(token.type)) {
      for (let i = token.map[0]; i < token.map[1]; i++) protectedLines.add(i)
    }
  }
  const normalized = raw => markdown.normalizeLink(markdown.utils.unescapeAll(raw))
  const replace = raw => {
    const url = before.has(raw) ? raw : normalized(raw)
    if (!before.has(url)) return raw
    const next = transform(url)
    return next === url ? raw : next
  }
  const rewritten = body.split('\n').map((line, index) => {
    if (protectedLines.has(index)) return line
    // Keep inline code spans byte-for-byte, even when their example links move.
    return line.split(/(\x60+.*?\x60+)/g).map((part, i) => i % 2 ? part : rewriteDestinations(part, replace)).join('')
  }).join('\n')
  const expectedStructure = linkStructure(body, transform, html => rewriteHtml(html, replace))
  if (!isDeepStrictEqual(docLinkDestinations(rewritten), wanted) ||
      !isDeepStrictEqual(linkStructure(rewritten, value => value), expectedStructure)) {
    throw new Error('无法安全改写 Markdown 链接：' + source)
  }
  return rewritten
}

function promptCandidates(root, values, cfg, read) {
  const requested = [...new Set(values['retire-prompt'] ?? [])].sort()
  if (!requested.length) return []
  const template = path.resolve(values['from-template'])
  const pkg = JSON.parse(fs.readFileSync(path.join(template, '..', 'package.json'), 'utf8'))
  if (pkg.name !== 'yondren-psycho-frame' || !pkg.version ||
      (cfg.templateVersion && cfg.templateVersion !== pkg.version)) {
    throw new Error('--from-template 须指向源项目版本的发布包 template/')
  }
  return requested.map(name => {
    if (!promptPath.test(name)) throw new Error('--retire-prompt 仅接受旧版 .agents/skills/<name>/SKILL.md 路径：' + name)
    const actual = read(name)
    if (!actual) return { path: name, action: 'absent' }
    const original = snapshot(template, name)
    if (!original || decode(actual).toString('utf8').replaceAll('\r\n', '\n') !==
        decode(original).toString('utf8').replaceAll('\r\n', '\n')) {
      return { path: name, action: 'keep', reason: '非原版模板或包含自定义内容' }
    }
    if (fs.readdirSync(path.join(root, posix.dirname(name))).some(file => file !== 'SKILL.md')) {
      return { path: name, action: 'keep', reason: '技能目录存在其他项目文件' }
    }
    return { path: name, action: 'remove', templateVersion: pkg.version }
  })
}

function plan(root, values) {
  if (isFrameworkRepo(root) || isLinkedWorktree(root)) throw new Error('请在消费者仓库根 checkout 整理')
  const cfg = readConfig(root)
  if (!fs.existsSync(path.join(root, '.psycho-frame.json'))) throw new Error('没有 .psycho-frame.json，请在旧骨架仓库执行')
  const head = git(root, ['rev-parse', '--verify', 'HEAD'])
  const names = [...new Set(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { raw: true })
    .split('\0').filter(Boolean))].sort()
  const files = names.filter(name => fs.existsSync(path.join(root, name)))
  const cache = new Map()
  const read = name => {
    if (!cache.has(name)) cache.set(name, snapshot(root, name))
    return cache.get(name)
  }
  const moves = new Map()
  const tasks = []
  const blockers = []
  const cards = readTaskCards(root)
  const archived = readTaskCards(root, { archived: true })
  const reports = new Map([...cards, ...archived].map(card => [card.file, taskReport(card.file, card.text)]))
  const activeReports = new Set(cards.filter(card => card.status !== 'DONE').map(card => reports.get(card.file).target))
  const worktrees = listWorktrees(root)
  for (const card of cards.filter(card => card.status === 'DONE')) {
    const { key, file } = card
    if (!TASK_KEY_RE.test(key) || !card.text.match(new RegExp('^- task_key: ' + key + '\\s*$', 'm')) ||
        [...cards, ...archived].filter(other => other.key === key).length !== 1) {
      blockers.push('任务编号有歧义或不合法：' + file)
      continue
    }
    if (worktrees.some(tree => tree.branch === key)) {
      blockers.push('已完成任务仍有 checkout：' + key)
      continue
    }
    const report = reports.get(file)
    if (report.error || (!report.exemption && (!report.target || !read(report.target)))) {
      blockers.push('任务报告缺失或无有效豁免：' + file + (report.target ? ' → ' + report.target : ''))
      continue
    }
    const taskTarget = 'tasks/archived/' + posix.basename(file)
    const entries = [{ source: file, target: taskTarget }]
    if (report.target && !report.target.startsWith('reports/archived/') && !activeReports.has(report.target)) {
      entries.push({ source: report.target, target: 'reports/archived/' + report.target.slice('reports/'.length) })
    }
    for (const { source, target } of entries) {
      if (read(target)) blockers.push('归档目标已经存在：' + target)
      moves.set(source, target)
    }
    tasks.push({ key, entries, ...(report.exemption ? { exemption: report.exemption } : {}) })
  }
  const markdownFiles = new Map()
  for (const name of [...new Set([...files, ...moves.keys()])].filter(name => /\.mdx?$/i.test(name))) {
    const entry = read(name)
    if (entry) markdownFiles.set(name, decode(entry).toString('utf8'))
  }
  const instructionFiles = new Set()
  const findings = []
  if (values.multica && markdownFiles.has('AGENTS.md')) {
    const queue = ['AGENTS.md']
    for (const name of queue) {
      if (instructionFiles.has(name)) continue
      instructionFiles.add(name)
      try {
        editOutsideRuntime(name, markdownFiles.get(name), content => {
          for (const raw of docLinkDestinations(content) ?? []) {
            const target = targetOf(name, raw)
            if (markdownFiles.has(target) &&
                (promptPath.test(target) || target === 'docs/development.md' || target === 'docs/cookbook/submit-pr.md')) {
              queue.push(target)
            }
          }
          return content
        })
      } catch (error) { blockers.push(error.message) }
    }
  }
  const instructionBodies = new Map()
  for (const name of instructionFiles) {
    try { instructionBodies.set(name, tidyInstructions(name, markdownFiles.get(name), findings)) }
    catch (error) { if (!blockers.includes(error.message)) blockers.push(error.message) }
  }
  const prompts = promptCandidates(root, values, cfg, read)
  for (const prompt of prompts.filter(row => row.action === 'remove')) {
    const references = [...markdownFiles].filter(([name, body]) => name !== prompt.path &&
      [...(docLinkDestinations(body) ?? [])].some(raw => targetOf(name, raw) === prompt.path)).map(([name]) => name)
    if (references.length) Object.assign(prompt, { action: 'keep', reason: '仍有文档引用', references })
  }
  const changes = new Map()
  const update = (name, before, after, action) => {
    if (!isDeepStrictEqual(before, after)) changes.set(name, { before, after, action })
  }
  const removed = new Set(prompts.filter(row => row.action === 'remove').map(row => row.path))
  for (const [name, body] of markdownFiles) {
    if (removed.has(name)) continue
    const destination = moves.get(name) ?? name
    const entry = read(name)
    if (destination !== name && !Buffer.from(body).equals(decode(entry))) {
      blockers.push('归档正文不是 UTF-8：' + name)
      continue
    }
    let next
    const source = instructionBodies.get(name) ?? body
    try {
      const rewrite = part => rewriteLinks(name, destination, part, moves)
      next = path.posix.basename(name) === 'AGENTS.md' || instructionFiles.has(name)
        ? editOutsideRuntime(name, source, rewrite)
        : rewrite(source)
    }
    catch (e) { blockers.push(e.message); continue }
    const report = reports.get(name)
    if (report?.bare && (destination !== name || moves.has(report.target))) {
      const target = moves.get(report.target) ?? report.target
      const relative = posix.relative(posix.dirname(destination), target).split('/')
        .map(part => encodeURIComponent(part).replace(/[()]/g, c => '%' + c.charCodeAt(0).toString(16))).join('/')
      const label = target.replace(/[\[\]]/g, char => '\\' + char)
      next = next.replace(/^- report:[^\r\n]*$/m, () => '- report: [' + label + '](' + relative + ')')
    }
    const after = { ...entry, data: Buffer.from(next).toString('base64') }
    if (destination !== name) {
      update(destination, read(destination), after, 'archive')
      update(name, entry, null, 'move-source')
    } else if (body !== next) update(name, entry, after, 'rewrite-links')
  }
  for (const name of removed) update(name, read(name), null, 'remove-retired-prompt')
  const staged = new Set(git(root, ['diff', '--cached', '--name-only', '-z'], { raw: true }).split('\0').filter(Boolean))
  for (const name of changes.keys()) if (staged.has(name)) blockers.push('请先取消暂存整理路径：' + name)
  const paths = [...changes].map(([name, { action, before, after }]) =>
    ({ path: name, action, before: describe(before), after: describe(after) }))
  const preview = { schemaVersion: 1, ok: blockers.length === 0, phase: 'preview', head, tasks, prompts,
    blockers, changes: paths, ...(values.multica ? { instructions: findings } : {}) }
  const id = sha256(json(preview))
  return { ...preview, id, operations: changes }
}

function apply(root, operations) {
  // Write destinations and updated links first. All entries are checked before writing,
  // and an ordinary failure rolls back completed operations in reverse order.
  const entries = [...operations].sort((a, b) => Number(a[1].after === null) - Number(b[1].after === null))
  for (const [name, { before }] of entries) {
    if (!isDeepStrictEqual(snapshot(root, name), before)) throw new Error('文件在操作中被修改：' + name)
  }
  const written = []
  try {
    for (const [name, { before, after }] of entries) {
      restoreExpected(root, name, before, after)
      written.push(name)
    }
  } catch (error) {
    const conflicts = []
    for (const name of written.reverse()) {
      const { before, after } = operations.get(name)
      try { restoreExpected(root, name, after, before) } catch { conflicts.push(name) }
    }
    if (conflicts.length) throw new Error(error.message + '\n需要人工恢复：' + conflicts.join('、'))
    throw error
  }
}

export function tidyWorkflow(root, values) {
  const preview = () => plan(root, values)
  if (values['dry-run']) {
    const { operations, ...result } = preview()
    return result
  }
  const state = gitStateDir(root)
  fs.mkdirSync(state, { recursive: true })
  const lock = path.join(state, 'tidy.lock')
  fs.mkdirSync(lock)
  try {
    const { operations, ...result } = preview()
    if (result.id !== values.apply) throw new Error('整理内容已有变动，请重新预览')
    if (!result.ok) throw new Error(result.blockers.join('\n'))
    apply(root, operations)
    return { ...result, phase: operations.size ? 'complete' : 'unchanged' }
  } finally { fs.rmdirSync(lock) }
}
