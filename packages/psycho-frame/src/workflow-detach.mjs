import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { git, gitStateDir } from './workflow.mjs'
import { atomicWrite, restoreExpected, snapshot } from './workflow-migrate.mjs'
import { backupBase, createBackup, decode, describe, json, loadBackup, sha256 } from './workflow-detach-backup.mjs'
import { checkoutInfo, inventory, pnpmLockWithoutPackage, retainedLinkBlockers } from './workflow-detach-plan.mjs'
import { migratePlatform, platformFor, platformPreview } from './workflow-detach-platform.mjs'

const operationsId = /^[a-f0-9]{64}$/

function withLock(root, dir, id, action) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const state = gitStateDir(root)
  fs.mkdirSync(state, { recursive: true, mode: 0o700 })
  const lock = path.join(state, 'migrate.lock')
  try { fs.mkdirSync(lock, { mode: 0o700 }) } catch (error) {
    if (error.code === 'EEXIST') throw new Error('已有迁移持锁；确认进程退出后方可清理 Git 私有迁移锁')
    throw error
  }
  const sharedLock = path.join(dir, id + '.lock')
  try {
    try { fs.mkdirSync(sharedLock, { mode: 0o700 }) } catch (error) {
      if (error.code === 'EEXIST') throw new Error('已有进程使用相同备份；确认退出后检查锁：' + sharedLock)
      throw error
    }
    try { return action(state) } finally { fs.rmdirSync(sharedLock) }
  } finally { fs.rmdirSync(lock) }
}

function plan(root, values) {
  const target = platformFor(root, values)
  const result = inventory(root, values, target)
  const histories = Object.fromEntries(result.docs.map(({ path: name }) =>
    [name, git(root, ['--literal-pathspecs', 'log', '--format=%H %aI', 'HEAD', '--', name])]))
  const record = { schemaVersion: 1, ...result, histories, ...(values['archive-done'] ? { archiveDone: true } : {}) }
  const id = sha256(json(record))
  return { record: { ...record, id }, target }
}

function planView(record, target, base) {
  const { id, head, branch, refs, worktrees, workspace, project, folder, blockers, retained, customized, statuses } = record
  const changes = Object.entries(record.changes).map(([name, { action, before, after }]) =>
    ({ path: name, action, before, after }))
  return {
    schemaVersion: 1, ok: blockers.length === 0, phase: 'preview', id, head, branch, refs, worktrees, workspace,
    project, folder, statuses, backup: path.join(base, id), backupFiles: record.backupFiles, blockers, changes,
    retained, customized, ...platformPreview(record, target),
  }
}

function checkFiles(root, record, allowed) {
  for (const [name, change] of Object.entries(record.changes)) {
    const actual = describe(snapshot(root, name))
    if (!allowed.some(key => isDeepStrictEqual(actual, change[key]))) {
      throw new Error('文件已有后续改动：' + name)
    }
    if (git(root, ['--literal-pathspecs', 'diff', '--cached', '--name-only', '--', name])) {
      throw new Error('先取消暂存迁移文件：' + name)
    }
  }
}

function writeFileChanges(root, record, read, rollback) {
  const files = Object.entries(record.changes)
  if (rollback) files.reverse()
  for (const [name, change] of files) {
    const before = read(name)
    restoreExpected(root, name, rollback ? change.entry : before, rollback ? before : change.entry)
    if (rollback || change.entry) continue
    let dir = path.dirname(path.join(root, name))
    while (dir !== root) {
      try { fs.rmdirSync(dir) } catch (error) {
        if (error.code === 'ENOENT') break
        if (['ENOTEMPTY', 'EEXIST'].includes(error.code)) break
        throw error
      }
      dir = path.dirname(dir)
    }
  }
}

export function detachWorkflow(root, values) {
  const base = backupBase(root, values['backup-dir'])
  if (values['dry-run']) {
    const { record, target } = plan(root, values)
    return planView(record, target, base)
  }
  const id = values.apply ?? values.resume ?? values.rollback
  if (!operationsId.test(id ?? '')) throw new Error('迁移操作 ID 须为 64 位 SHA-256')
  const dir = path.join(base, id)
  const rollback = Boolean(values.rollback)
  return withLock(root, base, id, state => {
    if (!fs.existsSync(dir)) {
      if (!values.apply) throw new Error('备份不存在：' + dir)
      const { record } = plan(root, values)
      if (record.id !== id) throw new Error('源内容或目标状态映射已变动，请重新预览')
      if (record.blockers.length) throw new Error(record.blockers.join('\n'))
      checkFiles(root, record, ['before'])
      Object.assign(record, {
        phase: 'backed-up', mapping: { tasks: {}, docs: {}, skills: {} }, pendingStatuses: {},
      })
      createBackup(root, dir, record, record.backupFiles)
    }

    const { record, read } = loadBackup(dir, id)
    const checkout = checkoutInfo(root)
    if (checkout.source !== record.source || (!rollback && (checkout.head !== record.head ||
        checkout.branch !== record.branch || !isDeepStrictEqual(checkout.refs, record.refs)))) {
      throw new Error('源仓库、分支或 Git 引用已有变更')
    }
    if (values.apply && (['workspace', 'project', 'folder'].some(key => values[key] !== record[key]) ||
        Boolean(values['archive-done']) !== Boolean(record.archiveDone))) {
      throw new Error('应用参数中的目标或归档模式与备份不同')
    }
    const save = () => {
      atomicWrite(path.join(dir, 'migration.json'), json(record))
      atomicWrite(path.join(dir, 'mapping.json'), json(record.mapping))
    }
    const result = phase => ({ schemaVersion: 1, ok: true, id, phase, backup: dir,
      workspace: record.workspace, project: record.project, mapping: record.mapping })
    const detached = path.join(state, 'detached.json')
    try {
      if (rollback) {
        if (record.phase === 'rolled-back') return result('rolled-back')
        checkFiles(root, record, ['before', 'after'])
        const binding = snapshot(state, 'multica.json')
        if (binding && !isDeepStrictEqual(binding, record.binding)) throw new Error('Multica 本地绑定已有后续变更')
        record.phase = 'rolling-back'
        save()
        writeFileChanges(root, record, read, true)
        restoreExpected(state, 'multica.json', null, record.binding)
        if (fs.existsSync(detached)) {
          const marker = JSON.parse(fs.readFileSync(detached, 'utf8'))
          if (marker.id === id) fs.unlinkSync(detached)
        }
        record.phase = 'rolled-back'
        save()
        return { ...result('rolled-back'), followUp: '请按映射核对平台产物及后续新增记录' }
      }
      if (['rolling-back', 'rolled-back'].includes(record.phase)) throw new Error('请重新预览，或继续原回滚操作')
      checkFiles(root, record, record.phase === 'complete' ? ['after']
        : record.phase === 'cleaning' ? ['before', 'after'] : ['before'])
      if (record.phase === 'complete') return result('unchanged')
      const lockChange = record.changes['pnpm-lock.yaml']
      if (lockChange) {
        const next = pnpmLockWithoutPackage(decode(read('pnpm-lock.yaml')).toString('utf8'))
        if (next === null || sha256(next) !== lockChange.after.sha256) {
          throw new Error('备份中的 pnpm 清理计划与当前版本不同，请回滚后重新预览')
        }
      }
      const binding = snapshot(state, 'multica.json')
      if (!isDeepStrictEqual(binding, record.binding) && !(record.phase === 'cleaning' && binding === null)) {
        throw new Error('Multica 本地绑定已有后续变更')
      }
      const target = platformFor(root, record)
      const checkRetainedLinks = () => {
        const blockers = retainedLinkBlockers(root, record.changes, target)
        if (blockers.length) throw new Error(blockers.join('\n'))
      }
      checkRetainedLinks()
      const scratch = fs.mkdtempSync(path.join(state, 'transfer-'))
      try { migratePlatform(root, record, target, read, scratch, save) }
      finally { fs.rmSync(scratch, { recursive: true, force: true }) }
      checkFiles(root, record, ['before', 'after'])
      checkRetainedLinks()
      record.phase = 'cleaning'
      save()
      atomicWrite(detached, json({ id, project: record.project }))
      writeFileChanges(root, record, read, false)
      restoreExpected(state, 'multica.json', record.binding, null)
      record.phase = 'complete'
      save()
      return result('complete')
    } catch (error) {
      error.operation = { id, phase: record.phase, backup: dir, mapping: record.mapping }
      throw error
    }
  })
}
