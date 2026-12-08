import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { atomicWrite, snapshot } from './workflow-migrate.mjs'
import { git } from './workflow.mjs'

export const sha256 = data => createHash('sha256').update(data).digest('hex')

function fileHash(file) {
  const fd = fs.openSync(file, 'r')
  const hash = createHash('sha256')
  const buffer = Buffer.alloc(1024 * 1024)
  try {
    let length
    while ((length = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, length))
    return hash.digest('hex')
  } finally { fs.closeSync(fd) }
}
export const json = value => JSON.stringify(value, null, 2) + '\n'
export const decode = entry => Buffer.from(entry.data, 'base64')
export const describe = entry => entry && { sha256: sha256(decode(entry)), mode: entry.mode }

export function checkPath(name) {
  if (typeof name !== 'string' || /[\x00-\x1f\\]/.test(name) ||
      name.split('/').some(part => ['', '.', '..', '.git'].includes(part.toLowerCase()))) {
    throw new Error('无效迁移路径：' + name)
  }
  return name
}

export function backupBase(root, option) {
  const target = path.resolve(option ?? path.join(os.homedir(), '.psycho-frame-backups'))
  let existing = target
  while (!fs.existsSync(existing)) existing = path.dirname(existing)
  const base = path.resolve(fs.realpathSync(existing), path.relative(existing, target))
  if (base === root || base.startsWith(root + path.sep)) throw new Error('备份目录须在仓库外')
  return base
}

function tar(args) {
  try {
    return execFileSync('tar', args, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
  } catch {
    throw new Error('无法读取或写入迁移文件归档')
  }
}

export function createBackup(root, dir, record, names) {
  const staging = fs.mkdtempSync(path.join(path.dirname(dir), '.backup-'))
  try {
    const source = path.join(staging, 'source')
    fs.mkdirSync(source, { mode: 0o700 })
    const manifest = Object.create(null)
    for (const name of names) {
      const entry = snapshot(root, checkPath(name))
      if (!entry) continue
      manifest[name] = describe(entry)
      atomicWrite(path.join(source, name), decode(entry), entry.mode)
    }
    const archive = path.join(staging, 'files.tar.gz')
    tar(['-czf', archive, '-C', source, '.'])
    const bundle = path.join(staging, 'repo.bundle')
    git(root, ['bundle', 'create', bundle, 'HEAD', '--branches', '--tags'])
    fs.chmodSync(bundle, 0o600)
    fs.chmodSync(archive, 0o600)
    const clone = path.join(staging, 'verify.git')
    git(root, ['clone', '--mirror', '--', bundle, clone])
    git(clone, ['fsck', '--connectivity-only'])
    for (const sha of new Set([record.head, ...Object.values(record.refs)])) {
      git(clone, ['cat-file', '-e', sha + '^{object}'])
    }
    const bundleHash = fileHash(bundle)
    for (const [name, change] of Object.entries(record.changes)) {
      if (JSON.stringify(manifest[name] ?? null) !== JSON.stringify(change.before)) {
        throw new Error('备份期间文件已变更：' + name)
      }
    }
    atomicWrite(path.join(staging, 'manifest.json'), json({ files: manifest, bundleHash }))
    atomicWrite(path.join(staging, 'migration.json'), json(record))
    atomicWrite(path.join(staging, 'mapping.json'), json(record.mapping))
    loadBackup(staging, record.id)
    fs.rmSync(source, { recursive: true })
    fs.rmSync(clone, { recursive: true })
    fs.renameSync(staging, dir)
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
}

export function loadBackup(dir, id) {
  const record = JSON.parse(fs.readFileSync(path.join(dir, 'migration.json'), 'utf8'))
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  if (record.schemaVersion !== 1 || record.id !== id) throw new Error('备份操作 ID 或版本不匹配')
  const archive = path.join(dir, 'files.tar.gz')
  const bundle = path.join(dir, 'repo.bundle')
  if (fileHash(bundle) !== manifest.bundleHash) throw new Error('Git bundle 摘要不匹配')
  const names = tar(['-tzf', archive]).toString().split('\n').filter(line => line && !line.endsWith('/'))
  if (names.length !== Object.keys(manifest.files).length ||
      new Set(names).size !== names.length ||
      names.some(name => !name.startsWith('./') || !Object.hasOwn(manifest.files, name.slice(2)))) {
    throw new Error('归档文件与清单不匹配')
  }
  const read = name => {
    const expected = manifest.files[checkPath(name)]
    if (!expected) return null
    const bytes = tar(['-xOzf', archive, './' + name])
    if (sha256(bytes) !== expected.sha256) throw new Error('归档字节校验失败：' + name)
    return { data: bytes.toString('base64'), mode: expected.mode }
  }
  for (const name of Object.keys(manifest.files)) read(name)
  for (const [name, { before, after, entry }] of Object.entries(record.changes)) {
    checkPath(name)
    if (JSON.stringify(after) !== JSON.stringify(describe(entry))) throw new Error('清理内容摘要不匹配：' + name)
    if (JSON.stringify(manifest.files[name] ?? null) !== JSON.stringify(before)) {
      throw new Error('原文件清单与操作记录不匹配：' + name)
    }
  }
  return { record, read }
}
