import { isDeepStrictEqual } from 'node:util'
import MarkdownIt from './vendor/markdown-it.cjs'

const maxNesting = 100
const markdown = new MarkdownIt({ html: true, maxNesting })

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

function parseBody(body) {
  const env = {}
  const tokens = markdown.parse(body, env)
  // The parser skips blocks beyond its nesting limit. Fail closed near that limit.
  if (tokens.some(token => token.level >= maxNesting - 1)) return null
  return { tokens: semanticTokens(tokens), references: env.references }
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
  return readback !== null && isDeepStrictEqual(readback, parseBody(expected))
}
