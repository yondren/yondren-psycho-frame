import fs from 'node:fs'
import path from 'node:path'
import { multica } from './workflow.mjs'
import { sha256 } from './workflow-detach-backup.mjs'

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const digest = /^[a-f0-9]{64}$/
const chunkSize = 24 * 1024

function block(data) {
  return '\n\n~~~\npsycho-frame-archive-v1\n' + JSON.stringify(data) + '\n~~~\n'
}

function readBlock(row) {
  const match = /^([~]{3,}|[\x60]{3,})[ \t]*\r?\npsycho-frame-archive-v1\r?\n([^\r\n]+)\r?\n\1[ \t]*$/m
    .exec(row.content ?? '')
  if (!match) throw new Error('归档附件格式无效：' + row.id)
  return JSON.parse(match[2])
}

function readAttachment(get, manifest) {
  const { name, hash, chunks } = readBlock(manifest)
  const invalid = () => new Error('归档附件摘要或分片不匹配：' + manifest.id)
  if (typeof name !== 'string' || !digest.test(hash) || !Array.isArray(chunks) ||
      !chunks.every(id => UUID.test(id)) || new Set(chunks).size !== chunks.length) throw invalid()
  const bytes = Buffer.concat(chunks.map((id, index) => {
    const row = get(id)
    if (row?.id !== id || row.workspace_id !== manifest.workspace_id || row.folder_id !== manifest.folder_id) throw invalid()
    const chunk = readBlock(row)
    if (chunk.hash !== hash || chunk.index !== index || typeof chunk.data !== 'string') throw invalid()
    const data = Buffer.from(chunk.data, 'base64')
    if (!data.length || data.length > chunkSize || data.toString('base64') !== chunk.data) throw invalid()
    return data
  }))
  if (sha256(bytes) !== hash) throw invalid()
  return { name, sha256: hash, bytes }
}

export function archiveAttachment(write, get, taskKey, entry, bytes) {
  const { path: name, sha256: hash } = entry
  if (sha256(bytes) !== hash) throw new Error('归档附件源字节不匹配：' + name)
  const chunks = []
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const index = chunks.length
    const data = bytes.subarray(offset, offset + chunkSize).toString('base64')
    const title = hash + ' · ' + (index + 1)
    const row = write(title, 'Psycho Frame 归档附件分片' + block({ hash, index, data }))
    chunks.push(row.id)
  }
  const title = taskKey + ' · ' + name
  const manifest = write(title, '使用 psycho-frame workflow archive-download 恢复文件。' + block({ name, hash, chunks }))
  const verified = readAttachment(get, manifest)
  if (verified.sha256 !== hash || verified.name !== name) throw new Error('归档附件回读不一致：' + name)
  return manifest.id
}

export function downloadArchivedAttachment(root, workspace, id, output) {
  if (!UUID.test(workspace) || !UUID.test(id)) throw new Error('请指定工作区和归档附件 Doc 的 UUID')
  const get = docId => multica(root, workspace, ['doc', 'get', docId])
  const manifest = get(id)
  if (manifest?.id !== id || manifest.workspace_id !== workspace) throw new Error('归档附件 Docs 归属异常')
  const { name, sha256, bytes } = readAttachment(get, manifest)
  const destination = path.resolve(output)
  fs.writeFileSync(destination, bytes, { flag: 'wx', mode: 0o600 })
  return { name, path: destination, sha256 }
}
