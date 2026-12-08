import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { readConfig } from './work-mode.mjs'

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const REPO = /^(?:github\.com\/|https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([a-z0-9-]+)\/([a-z0-9_.-]+)\/?$/i

export function git(root, args, { raw = false } = {}) {
  const output = execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
    timeout: 30000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  })
  return raw ? output : output.trimEnd()
}

export function githubRepo(url) {
  const match = typeof url === 'string' && REPO.exec(url)
  const name = match && match[2].replace(/\.git$/i, '')
  if (!name || name === '.' || name === '..') throw new Error('需要无凭据的 GitHub owner/repo URL')
  return ('github.com/' + match[1] + '/' + name).toLowerCase()
}

export function workflowOf(config) {
  const value = config.workflow
  if (value === undefined) return { schemaVersion: 1, mode: 'local' }
  const error = message => { throw new Error('.psycho-frame.json: workflow.' + message) }
  if (!value || typeof value !== 'object' || Array.isArray(value)) error('需要配置对象')
  if (value.schemaVersion !== 1) error('schemaVersion 必须为 1；新版配置需更新 CLI')
  if (value.mode === 'local') return { schemaVersion: 1, mode: 'local' }
  if (value.mode !== 'multica') error('mode 必须为 local 或 multica')
  let repo
  try { repo = githubRepo(value.repo) } catch (e) { error('repo ' + e.message) }
  const { baseBranch, issuePrefix } = value
  if (typeof baseBranch !== 'string' || !baseBranch || baseBranch.startsWith('-') || baseBranch === 'HEAD') {
    error('baseBranch 必须为 Git 分支名')
  }
  try { git(process.cwd(), ['check-ref-format', 'refs/heads/' + baseBranch]) }
  catch { error('baseBranch 必须为 Git 分支名') }
  if (typeof issuePrefix !== 'string' || !/^[A-Z][A-Z0-9]*$/.test(issuePrefix)) {
    error('issuePrefix 必须为大写字母开头的工作区前缀')
  }
  return { schemaVersion: 1, mode: 'multica', repo, baseBranch, issuePrefix }
}

export function readWorkflow(root) {
  return workflowOf(readConfig(root))
}

export function gitStateDir(root) {
  return path.join(git(root, ['rev-parse', '--path-format=absolute', '--git-dir']), 'psycho-frame')
}

export function readBinding(root) {
  let file
  try { file = path.join(gitStateDir(root), 'multica.json') } catch { return {} }
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) }
  catch (e) {
    if (e.code === 'ENOENT') return {}
    throw new Error('无法读取本地 Multica 绑定')
  }
}

export function multica(root, workspace, args) {
  try {
    const result = execFileSync(process.env.MULTICA_CLI_PATH || 'multica', [
      '--workspace-id', workspace, ...args, '--output', 'json',
    ], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 32 * 1024 * 1024 })
    return JSON.parse(result)
  } catch (e) {
    throw new Error('Multica ' + args.slice(0, 3).join(' ') + ' 失败；核对 CLI、访问权限和网络' +
      (e.code === 'ETIMEDOUT' ? '（超时）' : ''))
  }
}

function onlineIssue(root, workflow, workspace, project, issue) {
  if (!UUID.test(issue) && !new RegExp('^' + workflow.issuePrefix + '-[1-9][0-9]*$').test(issue)) {
    throw new Error('Issue 必须为 UUID 或匹配当前工作区前缀的 key')
  }
  const row = multica(root, workspace, ['issue', 'get', issue])
  if (row.workspace_id !== workspace || row.project_id !== project ||
      !new RegExp('^' + workflow.issuePrefix + '-[1-9][0-9]*$').test(row.identifier) ||
      (UUID.test(issue) ? row.id !== issue : row.identifier !== issue)) {
    throw new Error('Issue、workspace、project 或 Issue 前缀不匹配')
  }
  return row.identifier
}

export function validateTarget(root, workflow, options = {}) {
  const { workspace, project, issue, addRepoResource, withoutCheckout, handoffIssues = [] } = options
  if (!UUID.test(workspace) || !UUID.test(project)) throw new Error('请明确指定 --workspace 和 --project UUID')
  if (process.env.MULTICA_WORKSPACE_ID && process.env.MULTICA_WORKSPACE_ID !== workspace) {
    throw new Error('所选 workspace 与当前 Multica 运行上下文不一致')
  }
  const ws = multica(root, workspace, ['workspace', 'get', workspace])
  if (ws.id !== workspace || ws.issue_prefix !== workflow.issuePrefix) throw new Error('workspace 或 Issue 前缀不匹配')
  const prj = multica(root, workspace, ['project', 'get', project])
  if (prj.id !== project || prj.workspace_id !== workspace || prj.archived_at || prj.status === 'archived') {
    throw new Error('Multica project 不属于所选 workspace 或已归档')
  }
  const issueKey = issue ? onlineIssue(root, workflow, workspace, project, issue) : null
  for (const key of new Set(handoffIssues)) onlineIssue(root, workflow, workspace, project, key)

  const resources = multica(root, workspace, ['project', 'resource', 'list', project])
  const matches = resources.filter(row => {
    if (row.resource_type !== 'github_repo') return false
    try { return githubRepo(row.resource_ref.url) === workflow.repo } catch { return false }
  })
  if (matches.length > 1) throw new Error('项目存在重复的 GitHub 仓库资源')
  const resource = matches[0]
  if (!resource && !addRepoResource) throw new Error('项目缺少目标 GitHub 仓库资源')
  if (resource && (resource.project_id !== project || resource.workspace_id !== workspace)) {
    throw new Error('GitHub 资源归属与目标不匹配')
  }
  const resourceRef = resource?.resource_ref.ref
  if (resourceRef && ![workflow.baseBranch, 'refs/heads/' + workflow.baseBranch].includes(resourceRef)) {
    throw new Error('GitHub 资源的 checkout ref 与目标基线分支不匹配')
  }

  const branchRef = 'refs/heads/' + workflow.baseBranch
  let url = 'https://' + workflow.repo
  let remote = null
  if (!withoutCheckout) {
    const remoteNames = git(root, ['remote']).split('\n').filter(Boolean)
    remote = options.remote || (remoteNames.length === 1 ? remoteNames[0] : null)
    if (!remote || !remoteNames.includes(remote) || remote.startsWith('-')) {
      throw new Error('请用 --remote 选定 Git remote')
    }
    const urls = ['--all', '--push'].map(flag => git(root, ['remote', 'get-url', '--all', ...(flag === '--push' ? [flag] : []), remote]))
    for (const value of urls) {
      let normalized
      try { normalized = githubRepo(value) } catch { /* 非 GitHub URL 或多 URL */ }
      if (normalized !== workflow.repo) throw new Error('Git remote 与目标 GitHub 仓库不匹配')
    }
    url = urls[0]
  }
  let advertised
  try { advertised = git(root, ['ls-remote', '--symref', '--exit-code', '--', url, 'HEAD', branchRef]) }
  catch { throw new Error('无法读取目标 GitHub 仓库或解析基线分支') }
  const refs = advertised.split('\n').map(line => line.split('\t'))
  const baseSha = refs.find(([, ref]) => ref === branchRef)?.[0]
  if (!/^[a-f0-9]{40,64}$/.test(baseSha ?? '')) throw new Error('远端缺少目标基线分支')
  if (resource && !resourceRef && !refs.some(([value, ref]) => ref === 'HEAD' && value === 'ref: ' + branchRef)) {
    throw new Error('资源未指定 ref，GitHub 默认分支与目标基线不匹配')
  }
  if (!withoutCheckout) {
    try { git(root, ['merge-base', '--is-ancestor', baseSha, 'HEAD']) }
    catch { throw new Error('当前 checkout 须包含目标基线 ' + baseSha.slice(0, 12) + '；同步后重试') }
  }
  return { workspace, project, resourceId: resource?.id ?? null, remote, baseSha, issueKey }
}

export function addResource(root, workflow, target) {
  multica(root, target.workspace, ['project', 'resource', 'add', target.project, '--type', 'github_repo',
    '--url', 'https://' + workflow.repo, '--ref', workflow.baseBranch])
}
