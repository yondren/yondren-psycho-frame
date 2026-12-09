#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const file = process.env.PF_DETACH_MOCK_STATE
const state = JSON.parse(fs.readFileSync(file))
const args = process.argv.slice(4)
const [resource, command, subcommand] = args
const value = flag => args[args.indexOf(flag) + 1]
const save = () => fs.writeFileSync(file, JSON.stringify(state))
const emit = row => process.stdout.write(JSON.stringify(row))
const content = flag => fs.readFileSync(value(flag), 'utf8')
const owned = object => ({ id: randomUUID(), workspace_id: state.workspace, ...object })
const fail = () => { process.exitCode = 1 }

if (command === 'create' && state.fail === 'issue create before write' && resource === 'issue') {
  delete state.fail
  save()
  fail()
} else if (resource === 'project' && command === 'workflow') {
  emit({ project_id: state.project, workflow: { steps: ['todo', 'in_progress', 'blocked', 'backlog', 'done']
    .map(status_key => ({ status_key, handler: { type: state.activeStatuses || status_key === 'in_progress' ? 'agent' : 'none' } })) } })
} else if (resource === 'project') {
  emit({ id: state.project, workspace_id: state.workspace })
} else if (resource === 'doc' && command === 'folder') {
  if (subcommand === 'list') emit(state.folders)
  else {
    const folder = owned({ title: value('--title'), parent_id: value('--parent') })
    state.folders.push(folder)
    save()
    emit(folder)
  }
} else if (resource === 'doc') {
  const row = state.docs.find(item => item.id === subcommand)
  if (command === 'list') emit({ docs: state.docs, folders: state.folders })
  else if (command === 'get') emit(row)
  else if (command === 'history') emit(state.docHistory?.[row.id]?.[value('--version')])
  else if (command === 'create') {
    const doc = owned({ title: value('--title'), folder_id: value('--folder'), content: content('--content-file'), revision: 1 })
    state.docs.push(doc)
    save()
    emit(doc)
  } else if (command === 'edit') {
    if (state.concurrentDoc?.title === row.title) {
      row.content = row.content.replace(state.concurrentDoc.before, state.concurrentDoc.after)
      row.revision += 1
      delete state.concurrentDoc
      save()
    }
    const old = content('--old-file')
    if (!old || row.content.split(old).length !== 2) {
      fail()
      process.exit()
    }
    row.content = row.content.replace(old, () => content('--new-file'))
    row.revision += 1
    save()
    emit(row)
  } else if (command === 'update') {
    if (Number(value('--base-revision')) !== row.revision) {
      fail()
      process.exit()
    }
    if (state.rejectAppend && content('--content-file').includes('\n## 迁移引用\n') &&
        !row.content.includes('\n## 迁移引用\n')) {
      process.stderr.write('doc_merge_conflict\n')
      fail()
      process.exit()
    }
    row.content = content('--content-file')
    row.revision += 1
    if (row.title === 'decisions/README.md' && state.normalizeDecisionDoc) {
      row.content = row.content.replace('\n\n- Second', '\n- Second')
        .replace(/^ {2}(Continuation .*)$/gm, '$1')
        .replace('A > B', 'A &gt; B').replace(/^ {3}((?:Extra|Another) detail)$/gm, ' $1')
    }
    if (row.title === 'docs/cookbook/README.md' && state.normalizeCookbook) {
      row.content = row.content.replace('\n\n- Second entry', '\n- Second entry').trimEnd()
    }
    save()
    if (row.title === 'decisions/README.md' && state.fail === 'decision update after write') fail()
    else if (row.title === 'docs/cookbook/README.md' && state.fail === 'cookbook update after write') fail()
    else emit(row)
  } else fail()
} else if (resource === 'issue') {
  const row = state.issues.find(item => item.id === subcommand)
  if (command === 'list') emit({ issues: state.issues, has_more: false })
  else if (command === 'get') emit(row)
  else if (command === 'create') {
    let description = content('--description-file')
    for (const [i, arg] of args.entries()) {
      if (arg !== '--attachment') continue
      const attachment = args[i + 1]
      const label = path.basename(attachment)
      const id = randomUUID()
      state.attachments[id] = { name: label, data: fs.readFileSync(attachment).toString('base64') }
      description += state.fileMarkers
        ? '\n\n!file[' + label + '](https://multica.ai/api/attachments/' + id + '/download)'
        : '\n[' + label + '](attachment://' + id + ')\n'
    }
    const issue = owned({ title: value('--title'), project_id: value('--project'), status: value('--status'),
      identifier: 'MIG-' + (state.issues.length + 1), description, assignee_id: null })
    state.issues.push(issue)
    save()
    if (issue.status === 'blocked') fail()
    else emit(issue)
  } else if (command === 'update') {
    if (!args.includes('--no-start')) fail()
    else {
      row.status = value('--status')
      save()
      emit(row)
    }
  } else if (command === 'edit-description') {
    const old = content('--old-file')
    if (row.description !== old) fail()
    else {
      row.description = content('--new-file')
      if (state.fail === 'issue edit after write') {
        delete state.fail
        save()
        fail()
      } else {
        save()
        emit(row)
      }
    }
  } else fail()
} else if (resource === 'attachment' && command === 'download') {
  const row = state.attachments[subcommand]
  let bytes = Buffer.from(row.data, 'base64')
  if (state.fail === 'attachment download corrupt once') {
    delete state.fail
    save()
    bytes = Buffer.concat([bytes, Buffer.from('corrupt')])
  }
  fs.writeFileSync(path.join(value('--output-dir'), row.name), bytes)
} else if (resource === 'skill') {
  if (command === 'list') emit(state.skills)
  else if (command === 'get') emit(state.skills.find(item => item.id === subcommand))
  else if (command === 'create') {
    const skill = owned({ name: value('--name'), description: value('--description'),
      content: content('--content-file'), files: [], revision: 1 })
    state.skills.push(skill)
    save()
    emit(skill)
  } else fail()
} else fail()
