import { Marked } from './vendor/marked.mjs'

const markdown = new Marked({ gfm: true })

// Multica can drop blank lines between list items and unindent lazy paragraph
// continuations. First restrict the difference to those kinds of whitespace.
function withoutLineIndentAndBlanks(text) {
  return text.split(/\r\n?|\n/).map(line => line.replace(/^[ \t]+/, '')).filter(Boolean).join('\n')
}

export function matchesDocBody(actual, expected) {
  if (typeof actual !== 'string') return false
  if (actual === expected) return true
  if (withoutLineIndentAndBlanks(actual) !== withoutLineIndentAndBlanks(expected)) return false

  // Compare the rendered structure as strings. This keeps link destinations,
  // list nesting, paragraph boundaries and verbatim code content in the check.
  return markdown.parse(actual) === markdown.parse(expected)
}
