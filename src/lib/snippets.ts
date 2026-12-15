// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

export interface Snippet {
  label: string
  prefixes: string[]
  body: string
  description: string
}

interface SnippetFile {
  [name: string]: { prefix: string | string[]; body: string | string[]; description?: string }
}

export function parseSnippets(json: string): Snippet[] {
  const file = JSON.parse(json) as SnippetFile
  return Object.entries(file).map(([label, s]) => ({
    label,
    prefixes: Array.isArray(s.prefix) ? s.prefix : [s.prefix],
    body: Array.isArray(s.body) ? s.body.join('\n') : s.body,
    description: s.description ?? '',
  }))
}

export function previewOf(body: string): string {
  let out = body
  let prev: string
  // Repeat until stable: placeholders can nest, as in ${1:${2:x}}.
  do {
    prev = out
    out = out
      .replace(/\$\{\d+\|([^,|}]*)[^}]*\|\}/g, '$1')
      .replace(/\$\{\d+:([^${}]*)\}/g, '$1')
      .replace(/\$\{\d+\}/g, '')
  } while (out !== prev)
  return out.replace(/\$\d+/g, '').replace(/\\\$/g, '$').trimEnd()
}

// A snippet inserts whole lines, so it is offered only where nothing but indentation or a list dash precedes it.
export function atLineStart(before: string): boolean {
  return /^\s*(-\s+)?$/.test(before)
}
