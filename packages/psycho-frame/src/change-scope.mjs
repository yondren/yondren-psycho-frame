// 改动面报告：显式 base 的四层路径集合，输出带版本号的 JSON。
// 对标 DSH 官方 scripts/change-scope.ts 的裁剪版：base 必须显式提供，绝不猜测；
// parseArgs 严格校验参数，rev-parse 用 --end-of-options 防 ref 注入，
// merge-base 要求唯一，路径用 -z NUL 分隔解析。
// 用法: import { run } from './change-scope.mjs'; run(process.argv.slice(2))
import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'

const MAX_GIT_OUTPUT = 64 * 1024 * 1024

function parseOptions(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        base: { type: 'string' },
        head: { type: 'string', default: 'HEAD' },
      },
      strict: true,
    })
    if (values.base === undefined) throw new Error('必须显式提供 --base <ref>；不猜测 origin/<branch> 或上游')
    return { base: values.base, head: values.head }
  } catch (error) {
    console.error(`change-scope: ${error.message}`)
    process.exit(1)
  }
}

function spawnGit(cwd, args, encoding) {
  return execFileSync('git', ['-C', cwd, '-c', 'core.fsmonitor=false', ...args], {
    encoding,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: MAX_GIT_OUTPUT,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LANG: 'C', LC_ALL: 'C' },
  })
}

const gitBytes = (cwd, args) => spawnGit(cwd, args, 'buffer')

function requireGitText(cwd, args, context) {
  try {
    return spawnGit(cwd, args, 'utf8')
  } catch (e) {
    throw new Error(`${context}: ${String(e.stderr ?? e.message).trim() || `git 退出码 ${String(e.status)}`}`)
  }
}

function resolveCommit(root, label, ref) {
  try {
    const out = requireGitText(root, [
      '-c', 'core.warnAmbiguousRefs=true',
      'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`,
    ], `${label} ref ${JSON.stringify(ref)} 无法解析为 commit`)
    const commits = out.trim().split(/\r?\n/).filter(Boolean)
    if (commits.length !== 1) throw new Error(`${label} ref ${JSON.stringify(ref)} 未解析为唯一 commit`)
    return commits[0]
  } catch (e) {
    if (/\bambiguous\b/iu.test(String(e.message))) {
      throw new Error(`${label} ref ${JSON.stringify(ref)} 有歧义；使用全限定引用或 commit id`)
    }
    throw e
  }
}

function resolveMergeBase(root, baseSha, headSha) {
  let out
  try {
    out = requireGitText(root, ['merge-base', '--all', baseSha, headSha], 'base 与 head 无共同祖先')
  } catch (e) {
    throw new Error(`base 与 head 无共同祖先: ${e.message}`)
  }
  const bases = out.trim().split(/\r?\n/).filter(Boolean)
  if (bases.length !== 1) throw new Error(`base 与 head 的 merge-base 不唯一（${bases.length} 个）`)
  return bases[0]
}

function parsePathSet(buf) {
  const paths = new Set()
  let start = 0
  for (let end = 0; end < buf.length; end += 1) {
    if (buf[end] !== 0) continue
    if (end > start) paths.add(buf.subarray(start, end).toString('utf8'))
    start = end + 1
  }
  return [...paths].sort()
}

function diffPaths(root, args, context) {
  return parsePathSet(gitBytes(root, [
    'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=none',
    '--name-only', '-z', ...args, '--',
  ], context))
}

export function run(argv) {
  const options = parseOptions(argv)

  let root
  try {
    root = requireGitText(process.cwd(), ['rev-parse', '--show-toplevel'], '无法定位 Git worktree').trim()
  } catch (e) {
    console.error(`change-scope: ${e.message}`)
    process.exit(1)
  }

  try {
    const report = collectChangeScope({ root, base: options.base, head: options.head })
    console.log(`${JSON.stringify(report, null, 2)}\n`)
  } catch (e) {
    console.error(`change-scope: ${e.message}`)
    process.exit(1)
  }
}

/** 四层改动面对象；base 必须显式给出，解析失败抛错（调用方决定退出码）。毁灭门禁复用本函数。 */
export function collectChangeScope({ root, base, head = 'HEAD' }) {
  const baseSha = resolveCommit(root, 'base', base)
  const headSha = resolveCommit(root, 'head', head)
  const mergeBaseSha = resolveMergeBase(root, baseSha, headSha)
  return {
    formatVersion: 1,
    repositoryRoot: root,
    input: { base, head },
    resolved: { baseSha, headSha, mergeBaseSha },
    paths: {
      committed: diffPaths(root, [mergeBaseSha, headSha], '无法读取已提交路径'),
      staged: diffPaths(root, ['--cached'], '无法读取暂存路径'),
      unstaged: diffPaths(root, [], '无法读取未暂存路径'),
      untracked: parsePathSet(gitBytes(root, ['ls-files', '--others', '--exclude-standard', '-z', '--'], '无法读取未跟踪路径')),
    },
  }
}

/** 四层合并后的路径清单（去重、字典序）；毁灭门禁按它判断"改动面里有没有决策记录"。 */
export function changedPaths(report) {
  return [...new Set(Object.values(report.paths).flat())].sort()
}

// Internal snapshot API; the public scope v1 path schema stays unchanged.
export function diffEntries(root, args, { rootCommit = false } = {}) {
  const command = rootCommit ? ['diff-tree', '--root', '--no-commit-id', '-r'] : ['diff']
  const parts = gitBytes(root, [...command, '--raw', '--no-abbrev', '-z', '--no-renames',
    '--no-ext-diff', '--no-textconv', ...args, '--']).toString('utf8').split('\0')
  const entries = []
  for (let i = 0; i < parts.length - 1; i += 2) {
    const m = /^:(\d+) (\d+) ([a-f0-9]+) ([a-f0-9]+) ([A-Z])$/.exec(parts[i])
    if (!m) throw new Error('无法解析 Git diff 内容快照')
    entries.push({ path: parts[i + 1], mode: m[2], oid: m[4], status: m[5] })
  }
  return entries
}

export function commitSnapshots(root, mergeBaseSha, headSha) {
  const commits = requireGitText(root, ['rev-list', '--reverse', mergeBaseSha ? mergeBaseSha + '..' + headSha : headSha], '无法读取提交范围')
    .trim().split('\n').filter(Boolean)
  const snapshots = []
  for (const sha of commits) {
    const parents = requireGitText(root, ['rev-list', '--parents', '-n', '1', sha], '无法读取父提交').trim().split(' ').slice(1)
    for (const entry of diffEntries(root, parents.length ? [parents[0], sha] : [sha], { rootCommit: parents.length === 0 })) {
      if (entry.status !== 'D') snapshots.push({ ...entry, source: 'commit:' + sha.slice(0, 12) })
    }
  }
  return snapshots
}

export function readBlob(root, oid, limit) {
  if (!/^[a-f0-9]{40,64}$/.test(oid)) throw new Error('无效 blob OID')
  const size = Number(requireGitText(root, ['cat-file', '-s', oid], '无法读取 blob 大小'))
  if (size > limit) return { skipped: '超过扫描大小上限' }
  return { buffer: gitBytes(root, ['cat-file', 'blob', oid]) }
}
