import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { readBinding, readWorkflow, validateTarget, workflowOf } from './workflow.mjs'
import { createKnowledge, knowledgeMigration, readKnowledge } from './workflow-knowledge.mjs'
import { detachWorkflow } from './workflow-detach.mjs'
import { tidyWorkflow } from './workflow-tidy.mjs'
import { describePlan, executeMigration, migrationPlan } from './workflow-migrate.mjs'

const string = { type: 'string' }
const boolean = { type: 'boolean' }
const online = { workspace: string, project: string, remote: string, issue: string }
const config = { repo: string, 'base-branch': string, 'issue-prefix': string }
const migration = {
  ...config, ...online, to: string, 'from-template': string, 'cli-package': string, handoff: string,
  keep: { ...string, multiple: true }, 'add-repo-resource': boolean, 'dry-run': boolean,
  apply: string, resume: string, rollback: string,
}

const detach = {
  to: string, detach: boolean, workspace: string, project: string, folder: string,
  'from-template': string, 'status-map': string, 'backup-dir': string,
  keep: { ...string, multiple: true }, remove: { ...string, multiple: true },
  'dry-run': boolean, apply: string, resume: string, rollback: string,
}

export function parseOptions(args, options, allowPositionals = false) {
  try {
    return parseArgs({ args, options, strict: true, allowPositionals })
  } catch (e) {
    if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || e.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') {
      e.message = '未知参数 ' + e.message
    }
    if (e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' && /--base <value>/.test(e.message)) {
      e.message = '--base 需要一个 ref'
    }
    throw e
  }
}

export function workflowFromOptions(mode, values) {
  return workflowOf({ workflow: {
    schemaVersion: 1, mode, repo: values.repo, baseBranch: values['base-branch'], issuePrefix: values['issue-prefix'],
  } })
}

export function scaffoldOptions(args, cwd, action) {
  const { values, positionals } = parseOptions(args, { ...config, ...online, workflow: string }, true)
  if (positionals.some(arg => arg.startsWith('-'))) throw Object.assign(new Error('未知参数 ' + positionals[0]), { code: 'EARGS' })
  if (positionals.length > 1) throw Object.assign(new Error('最多提供一个目录参数'), { code: 'EARGS' })
  const target = positionals[0] ?? '.'
  const root = path.resolve(cwd, target)
  let workflow
  if (values.workflow === 'multica') {
    workflow = workflowFromOptions(values.workflow, values)
    if (action === 'adopt' && fs.existsSync(path.join(root, '.psycho-frame.json'))) {
      throw new Error('已有配置，请用 workflow migrate 切换')
    }
    const withoutCheckout = action === 'init' || !fs.existsSync(path.join(root, '.git'))
    const checked = validateTarget(fs.existsSync(root) ? root : cwd, workflow, { ...values, withoutCheckout })
    return { target, workflow, checked }
  }
  if ((values.workflow !== undefined && values.workflow !== 'local') ||
      Object.keys(values).some(key => key !== 'workflow')) {
    throw Object.assign(new Error('请使用 --workflow local|multica；目标参数用于 multica'), { code: 'EARGS' })
  }
  return { target }
}

export function doctorOptions(args) {
  const { values, positionals } = parseOptions(args, { ...online, multica: boolean, json: boolean }, true)
  if (positionals.some(arg => arg.startsWith('-'))) throw Object.assign(new Error('未知参数 ' + positionals[0]), { code: 'EARGS' })
  if (positionals.length > 1) throw Object.assign(new Error('最多提供一个目录参数'), { code: 'EARGS' })
  if (!values.multica && Object.keys(online).some(key => values[key] !== undefined)) {
    throw new Error('在线目标参数需要 --multica')
  }
  return { values, explicit: positionals[0] }
}

export function checkMultica(root, values, { requireIssue = true } = {}) {
  const workflow = readWorkflow(root)
  if (workflow.mode !== 'multica') throw new Error('当前仓库使用 local 工作流')
  if (requireIssue && !values.issue) throw new Error('用 --issue 指定当前 Issue UUID 或 key')
  const binding = readBinding(root)
  const target = validateTarget(root, workflow, {
    workspace: values.workspace ?? binding.workspace ?? process.env.MULTICA_WORKSPACE_ID,
    project: values.project ?? binding.project,
    issue: values.issue, remote: values.remote ?? binding.remote,
  })
  if (binding.resourceId && target.resourceId !== binding.resourceId) {
    throw new Error('绑定的资源 ID 已变化，请审查项目后重新绑定')
  }
  return { workflow, ...target }
}

export function runWorkflow(root, args) {
  const [command, ...rest] = args
  if (command === 'knowledge') return runKnowledge(root, rest)
  let values
  const fullMigration = command === 'migrate' && rest.includes('--detach')
  try {
    if (command === 'tidy') {
      values = parseOptions(rest, { json: boolean, 'dry-run': boolean, apply: string, multica: boolean,
        'from-template': string, 'retire-prompt': { ...string, multiple: true } }).values
      if (Boolean(values['dry-run']) === Boolean(values.apply) || values.apply === '') {
        throw new Error('指定 --dry-run 或 --apply <id>')
      }
      if (values.apply && !/^[a-f0-9]{64}$/.test(values.apply)) throw new Error('整理操作 ID 须为 64 位 SHA-256')
      if (values['retire-prompt']?.length && !values['from-template']) throw new Error('清理提示词时须提供 --from-template')
    } else {
      if (!['show', 'check', 'migrate'].includes(command)) throw new Error('可用子命令：show、check、migrate、tidy')
      values = parseOptions(rest, { json: boolean, ...(command === 'migrate' ? (fullMigration ? detach : migration) : command === 'check' ? online : {}) }).values
    }
    if (command === 'migrate') {
      const actions = ['dry-run', 'apply', 'resume', 'rollback'].filter(name => values[name] !== undefined)
      if (actions.length !== 1) throw new Error('指定 --dry-run、--apply、--resume 或 --rollback 中的一项')
      if (actions.some(name => values[name] === '')) throw new Error('操作 ID 不能为空')
      if (fullMigration) {
        if (values.resume || values.rollback) {
          if (Object.keys(values).some(name => !['json', 'detach', 'resume', 'rollback', 'backup-dir'].includes(name))) {
            throw new Error('恢复和回滚沿用备份中的源和目标')
          }
        } else if (values.to !== 'multica' || !values.workspace || !values.project || !values.folder) {
          throw new Error('完整迁移需要 --to multica、--workspace、--project 和 --folder')
        }
      } else if (values.resume || values.rollback) {
        if (Object.keys(values).some(name => !['json', 'resume', 'rollback'].includes(name))) {
          throw new Error('恢复和回滚沿用操作记录中的参数')
        }
      } else if (!['local', 'multica'].includes(values.to)) {
        throw new Error('指定 --to local 或 --to multica')
      } else if (values.to === 'local' && Object.keys(values).some(name => !['json', 'dry-run', 'apply', 'to'].includes(name))) {
        throw new Error('切回 local 只使用 --to 与操作参数')
      }
    }
  } catch (e) {
    const output = { schemaVersion: 1, ok: false, phase: 'arguments', error: e.message }
    if (rest.includes('--json')) console.log(JSON.stringify(output, null, 2))
    else console.error(e.message)
    return 2
  }

  let result
  try {
    if (command === 'tidy') {
      result = tidyWorkflow(root, values)
    } else if (command === 'show') {
      result = { schemaVersion: 1, ok: true, workflow: readWorkflow(root) }
    } else if (command === 'check') {
      result = { schemaVersion: 1, ok: true, ...checkMultica(root, values) }
    } else if (fullMigration) {
      result = detachWorkflow(root, values)
    } else if (values.resume || values.rollback) {
      result = executeMigration(root, values.resume ?? values.rollback, { rollback: Boolean(values.rollback) })
    } else {
      const plan = () => migrationPlan(root, values, workflowFromOptions(values.to, values))
      result = values['dry-run'] ? describePlan(plan()) : executeMigration(root, values.apply, { plan })
    }
  } catch (e) {
    result = { schemaVersion: 1, ok: false, phase: command, ...e.operation, error: e.message }
  }
  if (result.error && !values.json) console.error(result.error + (result.id ? '\n操作 ID ' + result.id : ''))
  else console.log(JSON.stringify(result, null, 2))
  return result.ok ? 0 : 1
}

function runKnowledge(root, args) {
  try {
    const [command, ...rest] = args
    if (command === 'read') {
      const { values, positionals } = parseOptions(rest, { workspace: string }, true)
      if (positionals.length !== 1) throw new Error('用 knowledge read <path> 读取一份文档')
      console.log(readKnowledge(root, positionals[0], values.workspace ?? readBinding(root).workspace ?? process.env.MULTICA_WORKSPACE_ID))
      return 0
    }
    if (command === 'create') {
      const { values } = parseOptions(rest, { ...online, folder: string, title: string, 'content-file': string })
      console.log(JSON.stringify(createKnowledge(root, checkMultica(root, values), values), null, 2))
      return 0
    }
    if (command !== 'migrate') throw new Error('可用子命令：knowledge migrate、knowledge read、knowledge create')
    const { values } = parseOptions(rest, { ...online, folder: string, file: { ...string, multiple: true }, 'dry-run': boolean, apply: string })
    if (Boolean(values['dry-run']) === Boolean(values.apply)) throw new Error('指定 --dry-run 或 --apply <id>')
    const target = checkMultica(root, values)
    console.log(JSON.stringify(knowledgeMigration(root, target, values), null, 2))
    return 0
  } catch (error) {
    console.error(error.message)
    return 1
  }
}
