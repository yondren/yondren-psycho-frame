import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { git, gitStateDir } from './workflow.mjs'
import { isFrameworkRepo, sanitizeName, walkFiles } from './init.mjs'
import { isLinkedWorktree, listWorktrees, TASK_KEY_RE } from './worktree.mjs'
import { knowledgePointer } from './workflow-knowledge.mjs'
import { snapshot } from './workflow-migrate.mjs'
import { checkPath, decode, describe, json, sha256 } from './workflow-detach-backup.mjs'

export const DEFAULT_STATUSES = {
  NOT_STARTED: 'todo', IN_PROGRESS: 'in_progress', BLOCKED: 'blocked', DEFERRED: 'backlog', DONE: 'done',
}
const CONFIG = '.psycho-frame.json'
const PACKAGE = 'yondren-psycho-frame'
const template = fileURLToPath(new URL('../template/', import.meta.url))
const TITLE = /^# (.+)$/m
const secrets = /(?:^|\/)(?:\.env(?:$|\.(?!example$))|\.npmrc$|\.netrc$|id_(?:rsa|ed25519)$)|\.(?:pem|key|p12|pfx|jks)$/i
const packageGroups = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
const scaffoldScripts = {
  'verify:docs': 'psycho-frame verify',
  'change-scope': 'psycho-frame scope',
  doctor: 'psycho-frame doctor',
}

function refsFor(root) {
  return Object.fromEntries(git(root, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags'])
    .split('\n').filter(Boolean).map(line => line.split(' ')))
}

export function checkoutInfo(root) {
  if (isLinkedWorktree(root) || isFrameworkRepo(root)) throw new Error('请用消费者仓库的独立根 checkout')
  const head = git(root, ['rev-parse', '--verify', 'HEAD'])
  const branch = git(root, ['symbolic-ref', '--short', 'HEAD'])
  const source = sha256(git(root, ['rev-list', '--max-parents=0', 'HEAD']).split('\n').sort()[0])
  return { head, branch, source, refs: refsFor(root) }
}

function templateFiles(option, cfg) {
  const files = new Map()
  const roots = [template]
  if (option) {
    const previous = path.resolve(option)
    const pkg = JSON.parse(fs.readFileSync(path.join(previous, '..', 'package.json'), 'utf8'))
    if (pkg.name !== PACKAGE || (cfg.templateVersion && pkg.version !== cfg.templateVersion)) {
      throw new Error('--from-template 需要源项目对应版本的发布包 template/')
    }
    roots.push(previous)
  }
  for (const directory of roots) {
    for (const name of walkFiles(directory)) {
      const key = name === 'gitignore' ? '.gitignore' : name
      const text = fs.readFileSync(path.join(directory, name), 'utf8')
      files.set(key, [...(files.get(key) ?? []), text])
    }
  }
  return files
}

export function relativeLink(source, raw) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(raw)) return null
  const [file] = raw.split(/[?#]/, 1)
  try {
    const name = path.posix.normalize(path.posix.join(path.posix.dirname(source), decodeURIComponent(file)))
    return checkPath(name)
  } catch { return null }
}

// Rewrite only Markdown link destinations outside code blocks.
export function markdownLinks(source, content, transform) {
  let fence
  return content.split('\n').map(line => {
    const marker = /^ {0,3}([~]{3,}|[\x60]{3,})/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = undefined
      return line
    }
    if (fence) return line
    return line.split(/(\x60+[^\x60]*\x60+)/).map((part, index) => index % 2 ? part : part.replace(
      /(\]\(|^\[[^\]]+\]:[ \t]*)(<[^>]+>|[^\s)]+)(?=\s|\)|$)/g, (match, prefix, url) => {
        const angle = url.startsWith('<')
        const raw = angle ? url.slice(1, -1) : url
        const file = relativeLink(source, raw)
        const next = file && transform(file, raw)
        return next ? prefix + (angle ? '<' + next + '>' : next) : match
      })).join('')
  }).join('\n')
}

function withoutPackage(data) {
  const pkg = JSON.parse(data)
  const original = structuredClone(pkg)
  for (const group of packageGroups) {
    if (pkg[group]?.[PACKAGE] === undefined) continue
    delete pkg[group][PACKAGE]
    if (!Object.keys(pkg[group]).length) delete pkg[group]
  }
  for (const [name, script] of Object.entries(scaffoldScripts)) {
    if (pkg.scripts?.[name] === script) delete pkg.scripts[name]
  }
  if (pkg.scripts && !Object.keys(pkg.scripts).length && Object.keys(original.scripts).length) delete pkg.scripts
  return { pkg, changed: !isDeepStrictEqual(pkg, original) }
}

function npmLockWithoutPackage(text) {
  const lock = JSON.parse(text)
  if (![2, 3].includes(lock.lockfileVersion) || !lock.packages?.['']) return null
  for (const group of packageGroups) {
    for (const [name, entry] of Object.entries(lock.packages)) {
      if (name && Object.hasOwn(entry[group] ?? {}, PACKAGE)) return null
    }
    if (lock.packages[''][group]) {
      delete lock.packages[''][group][PACKAGE]
      if (!Object.keys(lock.packages[''][group]).length) delete lock.packages[''][group]
    }
  }
  const entry = lock.packages['node_modules/' + PACKAGE]
  if (entry?.link || Object.keys(entry?.dependencies ?? {}).length || Object.keys(entry?.optionalDependencies ?? {}).length) return null
  delete lock.packages['node_modules/' + PACKAGE]
  if (lock.dependencies) delete lock.dependencies[PACKAGE]
  return json(lock)
}

export function pnpmLockWithoutPackage(text) {
  if (!/^lockfileVersion: ['"]?9\.0['"]?\r?$/m.test(text) || !/^  \.:\r?$/m.test(text)) return null
  let importer
  let section
  let skipping = 0
  const lines = []
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd()
    const indent = /^ */.exec(line)[0].length
    if (skipping && line && !line.trimStart().startsWith('#') && indent > skipping) {
      // The published framework is a leaf. Preserve complex lockfiles for a manual update.
      if (section !== 'importers' && /^\s+(?:dependencies|optionalDependencies|peerDependencies):/.test(line)) return null
      continue
    }
    if (line && !line.trimStart().startsWith('#')) skipping = 0
    if (!indent && /^\w+:/.test(line)) {
      section = line.split(':')[0]
      importer = undefined
    }
    if (section === 'importers' && indent === 2 && line.endsWith(':')) importer = line.trim()
    if (section === 'importers' && /^\s+['"]?yondren-psycho-frame['"]?:/.test(line)) {
      if (importer !== '.:' || indent !== 6) return null
      skipping = 6
      continue
    }
    if (['packages', 'snapshots'].includes(section) && /^  ['"]?yondren-psycho-frame@/.test(line)) {
      skipping = 2
      continue
    }
    lines.push(raw)
  }
  // Blank lines and comments do not end a pnpm mapping.
  let nextIndent = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trimEnd()
    if (!line || line.trimStart().startsWith('#')) continue
    const indent = /^ */.exec(line)[0].length
    if (nextIndent <= indent) {
      if (/^(?:packages|snapshots):$|^    (?:devDependencies|dependencies|optionalDependencies):$/.test(line)) {
        lines.splice(i, 1)
        continue
      }
      if (line === '  .:') lines[i] = lines[i].replace(':', ': {}')
    }
    nextIndent = indent
  }
  const next = lines.join('\n')
  return next.includes(PACKAGE) ? null : next
}

function sourceFiles(root) {
  return [...new Set(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { raw: true })
    .split('\0').filter(Boolean))].sort()
}

function sourceBody(name, entry, target) {
  const bytes = decode(entry)
  const value = bytes.toString('utf8')
  if (!Buffer.from(value).equals(bytes) || value.includes('\0')) throw new Error('预期 UTF-8 正文：' + name)
  const pointer = knowledgePointer(value)
  if (!pointer) return value
  const row = target.getDoc(pointer)
  if (row.id !== pointer || row.workspace_id !== target.workspace || typeof row.content !== 'string') {
    throw new Error('旧版 Docs 引用不可回读：' + name)
  }
  return row.content
}

export function retainedLinkBlockers(root, changes, target, files = sourceFiles(root)) {
  const removed = new Set(Object.keys(changes).filter(name => changes[name].after === null))
  const blockers = new Set()
  for (const name of files) {
    if (removed.has(name) || secrets.test(name) || !/\.(?:md|mdx)$/i.test(name) ||
        !fs.lstatSync(path.join(root, name), { throwIfNoEntry: false })?.isFile()) continue
    const entry = snapshot(root, checkPath(name))
    if (!entry) continue
    markdownLinks(name, sourceBody(name, entry, target), targetPath => {
      if (removed.has(targetPath)) blockers.add('保留文件仍引用拟删除路径：' + name + ' → ' + targetPath)
    })
  }
  return [...blockers]
}

export function inventory(root, values, target) {
  const checkout = checkoutInfo(root)
  const blockers = []
  const cache = new Map()
  const read = name => {
    if (!cache.has(name)) cache.set(name, snapshot(root, checkPath(name)))
    return cache.get(name)
  }
  const cfg = read(CONFIG)
  if (!cfg) throw new Error('未找到 .psycho-frame.json，请检查源 checkout 或使用 --resume')
  const config = JSON.parse(decode(cfg))
  const templates = templateFiles(values['from-template'], config)
  const files = sourceFiles(root)
  const keep = new Set((values.keep ?? []).map(checkPath))
  const remove = new Set((values.remove ?? []).map(checkPath))
  for (const name of [...keep, ...remove]) {
    if (!files.includes(name) || !read(name) || secrets.test(name)) throw new Error('指定文件不可迁移：' + name)
  }
  for (const name of remove) {
    if (!templates.has(name) || keep.has(name)) throw new Error('--remove 仅接受已审查的模板路径：' + name)
  }
  if (keep.has(CONFIG) || keep.has('package.json')) throw new Error('配置和依赖由迁移器处理')
  const worktrees = listWorktrees(root).filter(entry => entry.path !== root)
  for (const { branch } of worktrees) blockers.push('请先交接并安全移除 worktree：' + (branch ?? '(detached)'))

  const changes = Object.create(null)
  const update = (name, entry, action) => {
    const before = describe(read(name))
    const after = describe(entry)
    if (!isDeepStrictEqual(before, after)) changes[name] = { action, before, after, entry }
  }
  const textEntry = (name, value) => ({ data: Buffer.from(value).toString('base64'), mode: read(name)?.mode ?? 0o644 })
  const body = name => sourceBody(name, read(name), target)
  const pkg = read('package.json') ? withoutPackage(body('package.json')) : null
  const names = new Set([sanitizeName(path.basename(root)), pkg?.pkg.name].filter(Boolean))
  const matches = (name, source) => templates.get(name)?.some(sample =>
    sample === source || [...names].some(label => sample.replaceAll('{{PROJECT_NAME}}', label) === source))
  const docs = []
  const tasks = []
  const reports = []
  const skills = []
  const customized = []

  update(CONFIG, null, 'remove-config')
  if (pkg?.changed) update('package.json', textEntry('package.json', json(pkg.pkg)), 'remove-framework-package-and-scripts')
  if (pkg && JSON.stringify(pkg.pkg).match(/(?:yondren-psycho-frame|"[^"]*psycho-frame\s)/)) {
    blockers.push('package.json 仍含自定义骨架依赖或脚本，请先保全业务逻辑并移除旧入口')
  }
  for (const name of ['pnpm-lock.yaml', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'bun.lock']) {
    if (!files.includes(name) || !read(name) || !body(name).includes(PACKAGE)) continue
    const lock = name === 'pnpm-lock.yaml' ? pnpmLockWithoutPackage(body(name))
      : name.endsWith('.json') ? npmLockWithoutPackage(body(name)) : null
    if (lock === null) blockers.push('请先更新含骨架依赖的锁文件：' + name)
    else update(name, textEntry(name, lock), 'remove-framework-lock-entries')
  }
  for (const name of files) {
    if (name === CONFIG || name === 'package.json' || secrets.test(name) || keep.has(name)) continue
    const known = templates.has(name)
    const isKnowledge = /^(docs|decisions|tasks|reports)\/.+\.md$/.test(name)
    const skill = /^\.agents\/skills\/([^/]+)\/(.+)$/.exec(name)
    if (!known && !isKnowledge && !skill) continue
    if (!read(name)) continue
    const source = body(name)
    if (name === '.gitignore') {
      const next = source.replace(/^\/?(?:\.worktrees|\.psycho-frame-upgrade)\/?[ \t]*\r?\n/gm, '')
      update(name, textEntry(name, next), 'remove-framework-ignore-rules')
      continue
    }
    const exact = matches(name, source)
    const explicit = remove.has(name)
    if (known && !exact && !explicit && (!isKnowledge || /\/(?:AGENTS|README)\.md$/.test(name))) {
      customized.push(name)
      continue
    }
    const key = /^tasks\/\d{4}-\d{2}-\d{2}-(.+)\.md$/.exec(name)?.[1]
    if (key) {
      const field = label => new RegExp('^- ' + label + ': (.*)$', 'm').exec(source)?.[1]?.trim()
      const status = field('status')
      if (!TASK_KEY_RE.test(key) || (field('task_key') && field('task_key') !== key) ||
          !Object.hasOwn(target.statuses, status) || tasks.some(task => task.key === key)) {
        blockers.push('需修正旧任务标识、状态或重名：' + name)
        continue
      }
      const reportPaths = new Set()
      markdownLinks(name, source, candidate => {
        if (candidate.startsWith('reports/') && candidate.endsWith('.md')) reportPaths.add(candidate)
      })
      tasks.push({
        key, path: name, text: source, title: TITLE.exec(source)?.[1]?.trim() || key,
        status, mappedStatus: target.statuses[status], dates: { created: field('created'), updated: field('updated') },
        reportPaths: [...reportPaths], reports: [], attachments: [],
      })
    } else if (name.startsWith('reports/') && !known && isKnowledge) {
      reports.push({ path: name, text: source })
    } else if (skill) {
      skills.push({ name: skill[1], file: skill[2], path: name, text: source })
    } else if (isKnowledge || name === 'AGENTS.md') {
      docs.push({ path: name, text: source })
    }
    update(name, null, 'remove-after-verification')
  }

  for (const report of reports) {
    const owners = tasks.filter(task => task.reportPaths.includes(report.path) ||
      report.path === 'reports/' + task.key + '.md')
    if (owners.length === 1) owners[0].reports.push(report)
    else docs.push({ ...report, orphan: true })
  }
  for (const task of tasks) {
    const paths = new Set()
    for (const source of [task, ...task.reports]) {
      markdownLinks(source.path, source.text, name => {
        if (!name.startsWith('reports/') || name.endsWith('.md') || secrets.test(name)) return
        if (fs.existsSync(path.join(root, name)) && read(name)) paths.add(name)
        else blockers.push('找不到报告附件：' + name)
      })
    }
    task.attachments = [...paths].sort().map(name => ({ path: name, sha256: describe(read(name)).sha256 }))
    if (task.attachments.some((entry, i, all) => all.findIndex(row => path.basename(row.path) === path.basename(entry.path)) !== i)) {
      blockers.push('同一任务的附件文件名重复：' + task.key)
    }
    for (const name of paths) {
      if (!keep.has(name)) update(name, null, 'remove-after-attachment-verification')
    }
  }

  blockers.push(...retainedLinkBlockers(root, changes, target, files))
  const retained = files.filter(name => changes[name]?.after !== null)
  for (const name of retained) {
    if (secrets.test(name)) continue
    if (/^\.(?:github\/workflows|gitlab)\/.+\.ya?ml$|^(?:\.gitlab-ci\.yml|\.travis\.yml)$/.test(name) &&
        !keep.has(name) && read(name) && /(?:psycho-frame|pnpm (?:run )?(?:verify:docs|change-scope|doctor)\b)/.test(body(name))) {
      blockers.push('请先将自定义 CI 的工程门禁改为独立入口：' + name)
    }
  }
  for (const name of customized) {
    if (keep.has(name)) continue
    if (name === 'AGENTS.md' || name.startsWith('.agents/') || /^(tasks|reports)\//.test(name)) {
      blockers.push('请拆出项目独有指令，或显式确认保留/迁出定制骨架：' + name)
    }
  }
  const dirty = git(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'], { raw: true })
    .split('\0').filter(Boolean)
  const backupFiles = new Set([...Object.keys(changes), ...tasks.flatMap(task => task.attachments.map(entry => entry.path))])
  for (const entry of dirty) {
    const name = entry.slice(3)
    if (!secrets.test(name) && fs.lstatSync(path.join(root, name), { throwIfNoEntry: false })?.isFile()) backupFiles.add(name)
    if (entry[0] !== ' ' && entry[0] !== '?' && Object.hasOwn(changes, name)) blockers.push('请先取消暂存：' + name)
  }
  const binding = snapshot(gitStateDir(root), 'multica.json')
  return {
    ...checkout, workspace: target.workspace, project: target.project, folder: target.folder, statuses: target.statuses,
    config, binding, tasks, docs, skills, changes, backupFiles: [...backupFiles].sort(), worktrees,
    blockers: [...new Set(blockers)], retained, customized,
  }
}
