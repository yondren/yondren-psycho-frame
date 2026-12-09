import path from 'node:path'
import MarkdownIt from './vendor/markdown-it.cjs'

const posix = path.posix
const markdown = new MarkdownIt()

// Legacy bare paths are repository-relative. Markdown links are card-relative.
export function taskReport(file, text) {
  const raw = /^- report:[ \t]*(.*)$/m.exec(text)?.[1]?.trim()
  if (!raw) return { error: '缺少头字段 - report:' }
  if (/^(?:[^\r\n]+[，,] *)?豁免执行报告(?:[：:] *\S.*)?$/.test(raw)) return { exemption: raw }
  if (raw === '尚未执行' && /^- status: NOT_STARTED\s*$/m.test(text)) return { pending: true }

  const inline = markdown.parseInline(raw, {})[0]?.children ?? []
  const link = inline[0]?.type === 'link_open' && inline.at(-1)?.type === 'link_close' &&
    inline.filter(token => token.type === 'link_open').length === 1
  const destination = link ? inline[0].attrGet('href') : raw
  if (!destination || /[?#\\]/.test(destination) || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(destination)) {
    return { error: 'report 必须指向 reports/ 内的 Markdown 文件或明确记录豁免' }
  }
  let target
  try {
    const decoded = link ? decodeURIComponent(destination) : destination
    if (/[\\\x00-\x1f]/.test(decoded) || decoded.startsWith('/')) throw new Error('非法路径')
    target = posix.normalize(link ? posix.join(posix.dirname(file), decoded) : decoded)
  } catch {
    return { error: 'report 路径编码无效' }
  }
  if (!target.startsWith('reports/') || !target.endsWith('.md')) {
    return { error: 'report 必须指向 reports/ 内的 Markdown 文件或明确记录豁免' }
  }
  return { target, bare: !link }
}
