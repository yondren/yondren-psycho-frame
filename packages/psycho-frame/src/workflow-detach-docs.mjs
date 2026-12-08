import { isDeepStrictEqual } from 'node:util'
import MarkdownIt from './vendor/markdown-it.cjs'

const maxNesting = 100
const markdown = new MarkdownIt({ html: true, maxNesting })

function semanticTokens(tokens) {
  return tokens.map(({ type, tag, nesting, attrs, hidden, info, content, children }) => ({
    type, tag, nesting, attrs, hidden,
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

export function matchesDocBody(actual, expected) {
  if (typeof actual !== 'string') return false
  if (actual === expected) return true
  const readback = parseBody(actual)
  return readback !== null && isDeepStrictEqual(readback, parseBody(expected))
}
