import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { readConfig } from './work-mode.mjs'
import { isFrameworkRepo, walkFiles, sanitizeName, doctor } from './init.mjs'
import { isLinkedWorktree, readTaskCards, listWorktrees } from './worktree.mjs'
import { addResource, git, gitStateDir, validateTarget, workflowOf } from './workflow.mjs'
import { verifyDocs } from './verify-docs.mjs'

const packageRoot = fileURLToPath(new URL('../', import.meta.url))
const template = path.join(packageRoot, 'template')
const version = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version
const configFile = '.psycho-frame.json'
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const jsonText = value => JSON.stringify(value, null, 2) + '\n'

function checkedPath(root, rel) {
  let current = root
  for (const part of rel.split('/')) {
    if (!part || part === '.' || part === '..' || part.includes('\\')) throw new Error('无法处理路径 ' + rel)
    current = path.join(current, part)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink()) throw new Error('请先处理符号链接 ' + rel)
  }
  return current
}

export function snapshot(root, rel) {
  const file = checkedPath(root, rel)
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile()) throw new Error('预期普通文件 ' + rel)
  return { data: fs.readFileSync(file).toString('base64'), mode: stat.mode & 0o777 }
}

export function atomicWrite(file, data, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = path.join(path.dirname(file), '.psycho-frame-' + randomUUID())
  try {
    fs.writeFileSync(temp, data, { mode, flag: 'wx' })
    fs.chmodSync(temp, mode)
    fs.renameSync(temp, file)
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp)
  }
}

function restore(root, rel, value) {
  const file = checkedPath(root, rel)
  if (value) atomicWrite(file, Buffer.from(value.data, 'base64'), value.mode)
  else if (fs.existsSync(file)) fs.unlinkSync(file)
}

export function restoreExpected(root, rel, current, desired) {
  const actual = snapshot(root, rel)
  if (isDeepStrictEqual(actual, desired)) return
  if (!isDeepStrictEqual(actual, current)) throw new Error('文件在操作中被修改 ' + rel)
  restore(root, rel, desired)
}

function checkout(root) {
  if (isFrameworkRepo(root)) throw new Error('框架源码仓库请通过评审 PR 更新自身骨架')
  if (isLinkedWorktree(root)) throw new Error('迁移请使用仓库根 checkout')
  const head = git(root, ['rev-parse', '--verify', 'HEAD'])
  const branch = git(root, ['symbolic-ref', 'HEAD'])
  return { head, branch }
}

function dirtyPaths(root) {
  return git(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'])
    .split('\0').filter(Boolean).map(row => row.slice(3))
}

function handoffs(root, from, options) {
  const cards = readTaskCards(root).map(({ key, status, file }) => ({ key, status, file }))
  if (from.mode !== 'local') return { cards, handoffIssues: [], dispositions: {}, blockers: [] }
  const dispositions = options.handoff ? JSON.parse(fs.readFileSync(options.handoff, 'utf8')) : {}
  if (!dispositions || typeof dispositions !== 'object' || Array.isArray(dispositions)) {
    throw new Error('--handoff 需要 task_key 到去向的 JSON 对象')
  }
  const blockers = listWorktrees(root).slice(1).map(w => '先收束现有 worktree ' + (w.branch ?? '(detached)'))
  const handoffIssues = []
  for (const card of cards) {
    const target = Object.hasOwn(dispositions, card.key) ? dispositions[card.key] : undefined
    if (['IN_PROGRESS', 'BLOCKED'].includes(card.status)) blockers.push('先完成或交接任务 ' + card.key)
    else if (['NOT_STARTED', 'DEFERRED'].includes(card.status) && !target) blockers.push('请登记任务去向 ' + card.key)
    else if (card.status !== 'DONE' && !['NOT_STARTED', 'DEFERRED'].includes(card.status)) blockers.push('修正任务状态 ' + card.key)
    if (target !== undefined && target !== 'archive' && target !== 'defer') {
      if (typeof target !== 'string') throw new Error('无效任务去向 ' + card.key)
      handoffIssues.push(target)
    }
  }
  for (const key of Object.keys(dispositions)) {
    if (!cards.some(card => card.key === key)) throw new Error('找不到待交接任务 ' + key)
  }
  return { cards, handoffIssues, dispositions, blockers }
}

function scaffoldChanges(root, options, cfg, to, read, update, blockers) {
  if (to.mode === 'local') return
  const oldRoot = options['from-template'] && path.resolve(options['from-template'])
  const oldFiles = new Set()
  if (oldRoot) {
    const source = JSON.parse(fs.readFileSync(path.join(oldRoot, '..', 'package.json'), 'utf8'))
    const expected = cfg.templateVersion ?? '0.6.0'
    if (source.name !== 'yondren-psycho-frame' || source.version !== expected ||
        !fs.existsSync(path.join(oldRoot, configFile))) {
      throw new Error('--from-template 须指向版本 ' + expected + ' 的发布包 template/')
    }
    for (const name of walkFiles(oldRoot)) oldFiles.add(name)
  }
  const preserved = new Set(options.keep)
  const names = walkFiles(template).sort()
  for (const name of preserved) {
    if (!names.includes(name) || [configFile, 'package.json', 'gitignore'].includes(name)) {
      throw new Error('--keep 需要可独立保留的模板路径')
    }
  }
  const localName = sanitizeName(path.basename(root))
  for (const name of names) {
    if ([configFile, 'README.md', 'package.json', 'gitignore'].includes(name)) continue
    const actual = read(name)
    const next = fs.readFileSync(path.join(template, name), 'utf8').replaceAll('{{PROJECT_NAME}}', localName)
    if (actual === null) update(name, next)
    else if (actual !== next && !preserved.has(name)) {
      const old = oldFiles.has(name)
        ? fs.readFileSync(path.join(oldRoot, name), 'utf8').replaceAll('{{PROJECT_NAME}}', localName)
        : null
      if (old === actual) update(name, next)
      else if (old !== next) blockers.push('需要手工合并 ' + name + '，审查后可用 --keep 保留该文件')
    }
  }

  const packageText = read('package.json')
  const pkg = packageText ? JSON.parse(packageText) : { name: localName, private: true }
  const defaults = JSON.parse(fs.readFileSync(path.join(template, 'package.json'), 'utf8'))
  const pin = options['cli-package'] ?? version
  if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(pin) && !/^file:[\w./-]+\.tgz$/.test(pin)) {
    throw new Error('--cli-package 需要准确版本或 file: 本地候选 tarball')
  }
  const deps = Object.hasOwn(pkg.dependencies ?? {}, 'yondren-psycho-frame') ? 'dependencies' : 'devDependencies'
  pkg[deps] = { ...pkg[deps], 'yondren-psycho-frame': pin }
  pkg.scripts = { ...defaults.scripts, ...pkg.scripts }
  pkg.packageManager ??= defaults.packageManager
  update('package.json', jsonText(pkg))
  const ignore = read('.gitignore') ?? ''
  const missing = fs.readFileSync(path.join(template, 'gitignore'), 'utf8').split('\n')
    .filter(line => line && !line.startsWith('#') && !ignore.split(/\r?\n/).includes(line))
  if (missing.length) update('.gitignore', [ignore.trimEnd(), ...missing, ''].filter((line, index) => index > 0 || line).join('\n'))
  const config = JSON.parse(fs.readFileSync(path.join(template, configFile), 'utf8'))
  const oldBudgets = oldRoot ? JSON.parse(fs.readFileSync(path.join(oldRoot, configFile), 'utf8')).budgets : {}
  const budgets = { ...cfg.budgets }
  for (const [name, budget] of Object.entries(config.budgets ?? {})) {
    if (Object.hasOwn((oldBudgets ?? {}), name) && budgets[name] === oldBudgets[name] && !preserved.has(name)) {
      budgets[name] = budget
    }
  }
  cfg.budgets = { ...config.budgets, ...budgets }
  cfg.templateVersion = version
}

export function migrationPlan(root, options, to) {
  const start = checkout(root)
  if (!fs.existsSync(path.join(root, configFile))) throw new Error('请先接入 Psycho Frame 骨架')
  if (dirtyPaths(root).length) throw new Error('先提交或收束仓库中的现有改动，再预览迁移')
  const cfg = readConfig(root)
  const from = workflowOf(cfg)
  const files = {}
  const previous = {}
  const read = rel => {
    if (!Object.hasOwn(previous, rel)) previous[rel] = snapshot(root, rel)
    const value = previous[rel]
    return value && Buffer.from(value.data, 'base64').toString('utf8')
  }
  const update = (rel, text) => {
    const current = read(rel)
    if (current === text) return
    files[rel] = { before: previous[rel], after: { data: Buffer.from(text).toString('base64'), mode: previous[rel]?.mode ?? 0o644 } }
  }
  const bindingBefore = snapshot(gitStateDir(root), 'multica.json')
  const targetOptions = { workspace: options.workspace, project: options.project, remote: options.remote,
    issue: options.issue, addRepoResource: options['add-repo-resource'] }
  const { cards, handoffIssues, dispositions, blockers } = to.mode === 'multica'
    ? handoffs(root, from, options) : { cards: [], handoffIssues: [], dispositions: {}, blockers: [] }
  targetOptions.handoffIssues = handoffIssues
  const target = to.mode === 'multica' ? validateTarget(root, to, targetOptions) : null

  if (from.mode === 'local' && to.mode === 'multica') {
    scaffoldChanges(root, options, cfg, to, read, update, blockers)
  }
  if (!isDeepStrictEqual(from, to)) {
    cfg.workflow = to
    update(configFile, jsonText(cfg))
  }
  const contents = { start, from, to, target, targetOptions, previous, files, bindingBefore, cards, dispositions, blockers }
  let id = digest(contents)
  while (fs.existsSync(operationPath(root, id)) &&
      JSON.parse(fs.readFileSync(operationPath(root, id), 'utf8')).status === 'rolled-back') {
    id = digest(id)
  }
  return { id, start, from, to, target, targetOptions, files, bindingBefore, cards, dispositions, blockers }
}

export function describePlan(plan) {
  return {
    schemaVersion: 1, phase: 'preview', ok: plan.blockers.length === 0, id: plan.id,
    from: plan.from, to: plan.to, baseSha: plan.target?.baseSha,
    files: Object.entries(plan.files).map(([name, { before, after }]) => ({
      path: name, action: before ? 'update' : 'add', before: before && digest(before), after: digest(after),
    })),
    plannedResource: plan.target ? (plan.target.resourceId ? 'reuse' : 'add') : 'none',
    resourceId: plan.target?.resourceId, tasks: plan.cards, dispositions: plan.dispositions, blockers: plan.blockers,
  }
}

function operationPath(root, id) {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('无效的迁移操作 ID')
  return path.join(gitStateDir(root), id + '.json')
}

function withLock(root, work) {
  const dir = gitStateDir(root)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const lock = path.join(dir, 'migrate.lock')
  try { fs.mkdirSync(lock, { mode: 0o700 }) }
  catch (e) {
    if (e.code === 'EEXIST') throw new Error('已有迁移持锁；确认原进程已终止后，可清理 Git 私有目录中的 psycho-frame/migrate.lock')
    throw e
  }
  try { return work() } finally { fs.rmdirSync(lock) }
}

function verifyOperation(root, record, allowChanged) {
  if (!isDeepStrictEqual(checkout(root), record.start)) throw new Error('HEAD 或分支已变化；已提交的迁移请通过 Git revert 交付')
  if (git(root, ['diff', '--cached', '--name-only']).length) {
    throw new Error('请先取消暂存，恢复和回滚只操作工作树文件')
  }
  if (allowChanged && dirtyPaths(root).some(rel => !Object.hasOwn(record.files, rel))) {
    throw new Error('存在迁移范围外的改动，先收束后继续')
  }
  for (const [rel, { before, after }] of Object.entries(record.files)) {
    const actual = snapshot(root, rel)
    if (!isDeepStrictEqual(actual, before) && !isDeepStrictEqual(actual, after)) {
      throw new Error('文件已有后续编辑，请手工核对 ' + rel)
    }
  }
  const binding = snapshot(gitStateDir(root), 'multica.json')
  if (!isDeepStrictEqual(binding, record.bindingBefore) && !isDeepStrictEqual(binding, record.bindingAfter)) {
    throw new Error('本地 Multica 绑定已有后续修改')
  }
}

function apply(root, record, save) {
  verifyOperation(root, record, record.status !== 'complete')
  if (record.status === 'rolled-back' || record.status === 'rolling-back') throw new Error('已进入回滚，请完成回滚后重新预览')
  let target
  if (record.target) {
    target = validateTarget(root, record.to, record.targetOptions)
    if (target.baseSha !== record.target.baseSha || (record.target.resourceId && record.target.resourceId !== target.resourceId)) {
      throw new Error('预览后目标基线或资源已变化')
    }
    if (record.resourceRequested || !target.resourceId) {
      if (!target.resourceId) {
        if (record.resourceRequested) throw new Error('资源写入结果待确认；核对平台后再恢复，或回滚本地文件')
        record.resourceRequested = true
        save()
        addResource(root, record.to, record.target)
        target = validateTarget(root, record.to, { ...record.targetOptions, addRepoResource: false })
      } else if (!record.resourceRequested) {
        throw new Error('已有其他操作者绑定资源，请重新预览')
      }
    } else if (!record.target.resourceId) {
      throw new Error('预览后出现仓库资源，请重新预览')
    }
    if (record.resourceId && record.resourceId !== target.resourceId) throw new Error('已确认的资源 ID 已变化')
  }
  if (record.status === 'complete') {
    for (const [rel, { after }] of Object.entries(record.files)) {
      if (!isDeepStrictEqual(snapshot(root, rel), after)) throw new Error('已完成操作的文件发生变化 ' + rel)
    }
    if (!isDeepStrictEqual(snapshot(gitStateDir(root), 'multica.json'), record.bindingAfter)) throw new Error('已完成操作的绑定发生变化')
    return 'unchanged'
  }
  record.resourceId = target?.resourceId
  record.bindingAfter = target ? {
    mode: 0o600, data: Buffer.from(jsonText({
      workspace: target.workspace, project: target.project, remote: target.remote, resourceId: target.resourceId,
    })).toString('base64'),
  } : null
  save()
  for (const [rel, { before, after }] of Object.entries(record.files)) {
    restoreExpected(root, rel, before, after)
  }
  restoreExpected(gitStateDir(root), 'multica.json', record.bindingBefore, record.bindingAfter)
  const result = doctor({ cwd: root, stdout: () => {}, stderr: () => {} })
  const { errors } = verifyDocs(root)
  if (result.exitCode || errors.length) throw new Error([...result.issues, ...errors].join('\n'))
  record.status = 'complete'
  save()
  return 'complete'
}

export function executeMigration(root, id, { plan, rollback = false } = {}) {
  const file = operationPath(root, id)
  return withLock(root, () => {
    let record
    if (fs.existsSync(file)) record = JSON.parse(fs.readFileSync(file, 'utf8'))
    else {
      if (!plan) throw new Error('找不到操作，先用相同参数预览并应用')
      const candidate = plan()
      if (candidate.id !== id) throw new Error('预览后输入或现场已变化，请重新预览')
      if (candidate.blockers.length) throw new Error(candidate.blockers.join('\n'))
      const pending = fs.readdirSync(gitStateDir(root)).filter(name => /^[a-f0-9]{64}\.json$/.test(name))
        .map(name => JSON.parse(fs.readFileSync(path.join(gitStateDir(root), name), 'utf8')))
        .find(row => ['applying', 'rolling-back'].includes(row.status))
      if (pending) throw new Error('当前迁移尚未完成，请先恢复或回滚 ' + pending.id)
      record = { ...candidate, status: 'applying', bindingAfter: candidate.bindingBefore }
      atomicWrite(file, jsonText(record))
    }
    const save = () => atomicWrite(file, jsonText(record))
    let phase
    try {
      if (rollback && record.status !== 'rolled-back') {
        verifyOperation(root, record, false)
        record.status = 'rolling-back'
        save()
        for (const [rel, { before, after }] of Object.entries(record.files).reverse()) {
          restoreExpected(root, rel, after, before)
        }
        restoreExpected(gitStateDir(root), 'multica.json', record.bindingAfter, record.bindingBefore)
        record.status = 'rolled-back'
        save()
      }
      phase = rollback ? record.status : apply(root, record, save)
    } catch (e) {
      e.operation = { id, phase: record.status, resourceWriteAttempted: Boolean(record.resourceRequested), resourceId: record.resourceId }
      throw e
    }
    return { schemaVersion: 1, ok: true, phase, id, resourceId: record.resourceId,
      ...(rollback && record.resourceRequested ? { followUp: '请在平台核对新增资源及后续用量，由维护者决定是否移除' } : {}) }
  })
}
