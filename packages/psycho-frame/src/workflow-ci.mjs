import fs from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { readConfig } from './work-mode.mjs'
import { githubRepo, git, readWorkflow, workflowOf } from './workflow.mjs'

const SHA = /^[a-f0-9]{40}$/
const ZERO = '0'.repeat(40)

function commit(root, value, label) {
  if (!SHA.test(value ?? '') || value === ZERO) throw new Error('GitHub event 缺少有效 ' + label + ' SHA')
  try { return git(root, ['rev-parse', '--verify', '--end-of-options', value + '^{commit}']) }
  catch { throw new Error('无法读取 ' + label + ' 提交；checkout 需要完整历史') }
}

function atCommit(root, sha) {
  const entries = git(root, ['ls-tree', sha, '--', '.psycho-frame.json'])
  if (!entries) return workflowOf({})
  if (!/^100(?:644|755) blob /.test(entries)) throw new Error('提交中的 .psycho-frame.json 必须为普通文件')
  return workflowOf(JSON.parse(git(root, ['show', sha + ':.psycho-frame.json'])))
}

export function githubRange(root, eventName, eventFile) {
  const payload = JSON.parse(fs.readFileSync(eventFile, 'utf8'))
  const checkout = git(root, ['rev-parse', 'HEAD'])
  const mergedWorkflow = atCommit(root, checkout)
  if (!isDeepStrictEqual(readWorkflow(root), mergedWorkflow)) {
    throw new Error('工作树 workflow 配置与 checkout 提交不一致')
  }
  let base, head, branch, title, bootstrap = false
  if (eventName === 'pull_request') {
    const pr = payload.pull_request
    base = commit(root, pr?.base?.sha, 'PR base')
    head = commit(root, pr?.head?.sha, 'PR head')
    branch = pr.base.ref
    title = pr.title
    const parents = git(root, ['show', '-s', '--format=%P', checkout]).split(' ')
    if (parents.length !== 2 || parents[0] !== base || parents[1] !== head) {
      throw new Error('PR checkout 须为该事件 base/head 的合并结果；请对当前 PR head 重新运行')
    }
  } else if (eventName === 'push') {
    if (!payload.ref?.startsWith('refs/heads/')) return { skip: '仅检查分支 push' }
    branch = payload.ref.slice('refs/heads/'.length)
    head = commit(root, payload.after, 'push after')
    if (head !== checkout) throw new Error('checkout 与 push after SHA 不一致')
    bootstrap = payload.before === ZERO
    if (!bootstrap) {
      base = commit(root, payload.before, 'push before')
      try { git(root, ['merge-base', '--is-ancestor', base, head]) }
      catch { throw new Error('基线 push 必须为 fast-forward') }
    }
  } else {
    throw new Error('GitHub event 必须为 pull_request 或 push')
  }

  const headWorkflow = atCommit(root, head)
  const baseWorkflow = bootstrap ? headWorkflow : atCommit(root, base)
  const multicaModes = [baseWorkflow, headWorkflow].filter(w => w.mode === 'multica')
  const multica = multicaModes[0]
  if (!isDeepStrictEqual(mergedWorkflow, headWorkflow)) {
    throw new Error('合并结果的 workflow 与 PR head 不一致；请先同步基线配置')
  }
  if (!multica) {
    if (bootstrap) base = git(root, ['rev-list', '--max-parents=0', head]).split('\n').at(-1)
    return { base, head, baseWorkflow, headWorkflow }
  }
  if (multicaModes.length === 2 && !isDeepStrictEqual(multicaModes[0], multicaModes[1])) {
    throw new Error('仓库、基线或前缀变更需要先按迁移流程切回 local')
  }
  if (githubRepo('github.com/' + payload.repository?.full_name) !== multica.repo) {
    throw new Error('GitHub event 仓库与 workflow.repo 不一致')
  }
  if (branch !== multica.baseBranch) {
    if (eventName !== 'pull_request') return { skip: '仅检查配置基线分支的 push' }
    const reviewBase = readConfig(root).stackedReviewBase
    if (reviewBase?.ref !== branch || reviewBase?.sha !== base ||
        !isDeepStrictEqual(baseWorkflow, headWorkflow) || baseWorkflow.mode !== 'multica') {
      throw new Error('PR 目标分支须匹配 workflow.baseBranch 或显式固定的 stackedReviewBase')
    }
    try { git(root, ['merge-base', '--is-ancestor', base, head]) }
    catch { throw new Error('堆叠 PR head 必须包含固定的评审基线') }
  }
  let issueKey
  if (eventName === 'pull_request') {
    issueKey = new RegExp('^(' + multica.issuePrefix + '-[1-9][0-9]*):\\s+\\S').exec(title ?? '')?.[1]
    if (!issueKey) throw new Error('PR 标题须为 ' + multica.issuePrefix + '-<编号>: <摘要>')
  }
  return { base, head, baseWorkflow, headWorkflow, multica, issueKey, bootstrap }
}

export function issueTrailerErrors(root, commits, workflow, expected) {
  const errors = []
  const pattern = new RegExp('^Issue-Key:\\s*(' + workflow.issuePrefix + '-[1-9][0-9]*)$', 'i')
  for (const { sha } of commits) {
    const lines = git(root, ['show', '-s', '--format=%(trailers:key=Issue-Key,only,unfold)', sha])
      .split('\n').filter(Boolean)
    const key = lines.length === 1 ? pattern.exec(lines[0])?.[1] : undefined
    if (!key || !key.startsWith(workflow.issuePrefix + '-') || (expected && expected !== key)) {
      errors.push('提交 ' + sha.slice(0, 12) + ' 需要恰好一个匹配的 Issue-Key trailer（' +
        (expected ?? workflow.issuePrefix + '-<编号>') + '）')
    }
  }
  return errors
}
