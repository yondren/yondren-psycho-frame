import { isDeepStrictEqual } from 'node:util'
import MarkdownIt from './vendor/markdown-it.cjs'

const maxNesting = 100
const markdown = new MarkdownIt({ html: true, maxNesting })
const autolinkMarkdown = new MarkdownIt({ html: true, maxNesting, linkify: true })

function semanticTokens(tokens) {
  return tokens.map(({ type, tag, nesting, attrs, hidden, info, content, children }) => ({
    type, tag, nesting, attrs,
    // Tight lists suppress paragraph wrappers without removing paragraph boundaries.
    hidden: type === 'paragraph_open' || type === 'paragraph_close' ? undefined : hidden,
    info: type === 'fence' ? info : undefined,
    // The inline container holds the original Markdown as well as parsed children.
    content: children ? semanticTokens(children) : content,
  }))
}

function parseBody(body, flatten = tokens => tokens, parser = markdown) {
  const env = {}
  const tokens = parser.parse(body, env)
  // The parser skips blocks beyond its nesting limit. Fail closed near that limit.
  if (tokens.some(token => token.level >= maxNesting - 1)) return null
  return { tokens: semanticTokens(flatten(tokens)), references: env.references }
}

export function docWriteBody(body) {
  const blocks = markdown.parse(body, {}).filter(token => token.level === 0 && token.map)
  const lines = body.split('\n')
  if (!blocks.some(({ type, map }) => type === 'ordered_list_open' && /^ {1,3}\d/.test(lines[map[0]]))) return body
  // The Docs editor may absorb adjacent indented blocks into the preceding numbered item.
  // Shift whole top-level blocks, keeping relative indentation inside each block.
  for (const { map: [start, end], type } of blocks) {
    if (type === 'code_block' || type === 'html_block') continue
    const prefix = lines[start].match(/^ {1,3}(?=\S)/)?.[0]
    if (!prefix) continue
    for (let i = start; i < end; i++) {
      if (lines[i].startsWith(prefix)) lines[i] = lines[i].slice(prefix.length)
    }
  }
  const shifted = lines.join('\n')
  return matchesDocBody(shifted, body) ? shifted : body
}

function mergedListProjection(tokens) {
  return tokens.filter(({ type, level, markup }) =>
    !(level === 0 && (type === 'ordered_list_open' || type === 'ordered_list_close')) &&
    !(level === 1 && type === 'list_item_close' && (markup === '.' || markup === ')')))
}

function listBoundaries(body) {
  const tokens = markdown.parse(body, {})
  const lists = tokens.filter(token => token.type === 'ordered_list_open')
  if (lists.some(token => token.level !== 0 || token.attrs)) return null
  const headings = tokens.filter(token => token.type === 'heading_open' && token.level === 0)
  return { lists: lists.length, headings: headings.length }
}

// Recognize the legacy write damage for repair only. Final readback still compares every boundary.
export function hasCollapsedDocLists(actual, expected) {
  if (typeof actual !== 'string') return false
  const before = listBoundaries(expected)
  const after = listBoundaries(actual)
  if (!before || !after || after.lists < 1 || after.lists >= before.lists || after.headings >= before.headings) return false
  const readback = parseBody(actual, mergedListProjection)
  return readback !== null && isDeepStrictEqual(readback, parseBody(expected, mergedListProjection))
}

export function docLinkDestinations(body) {
  const env = {}
  const destinations = new Set()
  const visit = tokens => {
    for (const token of tokens) {
      const destination = token.attrGet(token.type === 'image' ? 'src' : 'href')
      if (destination) destinations.add(destination)
      if (token.children) visit(token.children)
      if (token.type === 'html_inline' || token.type === 'html_block') {
        for (const [, quoted, single, bare] of token.content.matchAll(/\s(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
          destinations.add(markdown.utils.unescapeAll(quoted ?? single ?? bare))
        }
      }
    }
  }
  const tokens = markdown.parse(body, env)
  if (tokens.some(token => token.level >= maxNesting - 1)) return null
  visit(tokens)
  for (const { href } of Object.values(env.references ?? {})) destinations.add(href)
  return destinations
}

export function matchesDocBody(actual, expected) {
  if (typeof actual !== 'string') return false
  if (actual === expected) return true
  const readback = parseBody(actual)
  // Docs can turn bare URLs into links. Predict their destinations from the source only,
  // so changing a destination or removing an explicit link in the readback still fails.
  return readback !== null && (isDeepStrictEqual(readback, parseBody(expected)) ||
    isDeepStrictEqual(readback, parseBody(expected, undefined, autolinkMarkdown)))
}
