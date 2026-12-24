// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import type * as vscode from 'vscode'

export type Flavour = 'manifest' | 'install' | 'pipeline'

const API_VERSIONS: [Flavour, RegExp][] = [
  ['manifest', /^\s*apiVersion:\s*["']?miabi\.io\/v1["']?\s*(#.*)?$/m],
  ['install', /^\s*apiVersion:\s*["']?install\.miabi\.io\/v1["']?\s*(#.*)?$/m],
]

// Only the head is read: manifests declare apiVersion at the top, and this runs on every editor switch.
const HEAD = 4096

// Pipelines share apiVersion miabi.io/v1 with manifests; only the top-level kind tells them apart.
const PIPELINE_KIND = /^kind:\s*["']?Pipeline["']?\s*(#.*)?$/m

export function flavourOf(text: string): Flavour | undefined {
  const head = text.slice(0, HEAD)
  const flavour = API_VERSIONS.find(([, re]) => re.test(head))?.[0]
  return flavour === 'manifest' && PIPELINE_KIND.test(head) ? 'pipeline' : flavour
}

const ANY_API_VERSION = /^\s*apiVersion:/m

// A glob only claims files that declare no apiVersion: one naming another API (Kubernetes, Compose) is never Miabi's.
export function schemaFlavour(text: string | undefined, path: string, globs: string[]): Flavour | undefined {
  const head = text?.slice(0, HEAD)
  if (head !== undefined) {
    const flavour = flavourOf(head)
    if (flavour || ANY_API_VERSION.test(head)) {
      return flavour
    }
  }
  return globs.some((g) => globToRegExp(g).test(path)) ? 'manifest' : undefined
}

export function isManifest(doc: Pick<vscode.TextDocument, 'languageId' | 'getText'>): boolean {
  return doc.languageId === 'yaml' && flavourOf(doc.getText()) === 'manifest'
}

export interface ResourceRef {
  kind: string
  name: string
  line: number
}

const SEPARATOR = /^---\s*(#.*)?$/
const KIND = /^kind:\s*["']?([A-Za-z]+)["']?\s*(#.*)?$/
const METADATA_BLOCK = /^metadata:\s*(#.*)?$/
const METADATA_FLOW = /^metadata:\s*\{(.*)\}\s*(#.*)?$/
const NAME_VALUE = String.raw`["']?([A-Za-z0-9][A-Za-z0-9._-]*)["']?`
const BLOCK_NAME = new RegExp(String.raw`^(\s+)name:\s*${NAME_VALUE}\s*(#.*)?$`)
const FLOW_NAME = new RegExp(String.raw`(?:^|,)\s*name:\s*${NAME_VALUE}\s*(?:,|$)`)

// Scans instead of parsing: a file being typed into is usually invalid YAML, and lenses must survive that.
export function resources(text: string): ResourceRef[] {
  const out: ResourceRef[] = []
  let kind: string | undefined
  let kindLine = -1
  let name = ''
  let inMetadata = false
  let metadataIndent: number | undefined

  const flush = (): void => {
    if (kind && name) {
      out.push({ kind, name, line: kindLine })
    }
    kind = undefined
    name = ''
    inMetadata = false
  }

  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (SEPARATOR.test(line)) {
      flush()
      continue
    }
    if (inMetadata) {
      if (/^[^\s#]/.test(line)) {
        inMetadata = false
      } else {
        const indent = /^(\s+)[^\s#]/.exec(line)?.[1].length
        metadataIndent ??= indent
        const m = BLOCK_NAME.exec(line)
        if (m && !name && m[1].length === metadataIndent) {
          name = m[2]
        }
        continue
      }
    }
    const k = KIND.exec(line)
    if (k) {
      kind = k[1]
      kindLine = i
      continue
    }
    if (METADATA_BLOCK.test(line)) {
      inMetadata = true
      metadataIndent = undefined
      continue
    }
    const flow = METADATA_FLOW.exec(line)
    if (flow) {
      name = FLOW_NAME.exec(flow[1])?.[1] ?? ''
    }
  }
  flush()
  return out
}

export interface Reference {
  kind: string
  name: string
  line: number
  start: number
  end: number
}

// Keys whose value names another resource; the same rules drive completion, definition and checks.
export const REFERENCE_KEYS: Record<string, string> = {
  app: 'Application',
  volume: 'Volume',
  config: 'Config',
  secretRef: 'Secret',
  keySecretRef: 'Secret',
  registry: 'Registry',
  repository: 'GitRepository',
}

// Too common in embedded config files, or a PEM in a Certificate's import, to be references in every kind.
const SCOPED_KEYS: Record<string, { target: string; kinds: string[] }> = {
  certificate: { target: 'Certificate', kinds: ['Route', 'Domain'] },
  domain: { target: 'Domain', kinds: ['Certificate'] },
}

function targetOf(key: string, kind: string | undefined): string | undefined {
  const scoped = SCOPED_KEYS[key]
  if (scoped) {
    return kind && scoped.kinds.includes(kind) ? scoped.target : undefined
  }
  return REFERENCE_KEYS[key]
}

const ANY_REFERENCE_KEY = [...Object.keys(REFERENCE_KEYS), ...Object.keys(SCOPED_KEYS)].join('|')

const KEYED_REF = new RegExp(
  String.raw`(^|[\s{,])(${ANY_REFERENCE_KEY}):\s*["']?([A-Za-z0-9][A-Za-z0-9._-]*)`,
  'g',
)
const SECRET_REF = /\$\{\{\s*secrets\.([A-Za-z0-9_][A-Za-z0-9._-]*)\s*\}\}/g
const MIDDLEWARES_FLOW = /^\s*middlewares:\s*\[([^\]]*)\]/
const MIDDLEWARES_BLOCK = /^(\s*)middlewares:\s*(#.*)?$/
const LIST_ITEM = /^(\s*)-\s*["']?([A-Za-z0-9][A-Za-z0-9._-]*)["']?\s*(#.*)?$/

const ANY_KIND = /^\s*(?:-\s+)?kind:\s*["']?([A-Za-z]+)["']?\s*(#.*)?$/

// The kind each line belongs to: the closest one above, which finds resources inlined in a Project, else the document's first.
export function kindsByLine(lines: string[]): (string | undefined)[] {
  const out: (string | undefined)[] = []
  let kind: string | undefined
  let start = 0
  for (let i = 0; i < lines.length; i++) {
    if (SEPARATOR.test(lines[i])) {
      kind = undefined
      start = i + 1
    } else {
      const k = ANY_KIND.exec(lines[i])?.[1]
      if (k && !kind) {
        out.fill(k, start)
      }
      kind = k ?? kind
    }
    out.push(kind)
  }
  return out
}

export function referencesIn(text: string): Reference[] {
  const out: Reference[] = []
  const lines = text.split(/\r?\n/)
  const kinds = kindsByLine(lines)
  let middlewareIndent: number | undefined
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const code = line.replace(/(^|\s)#.*$/, '')
    if (middlewareIndent !== undefined) {
      const item = LIST_ITEM.exec(code)
      if (item && item[1].length >= middlewareIndent) {
        const start = code.indexOf(item[2], item[1].length)
        out.push({ kind: 'Middleware', name: item[2], line: i, start, end: start + item[2].length })
        continue
      }
      if (code.trim() !== '') {
        middlewareIndent = undefined
      }
    }
    const block = MIDDLEWARES_BLOCK.exec(code)
    if (block) {
      middlewareIndent = block[1].length
      continue
    }
    const flow = MIDDLEWARES_FLOW.exec(code)
    if (flow) {
      const open = code.indexOf('[')
      for (const m of flow[1].matchAll(/[A-Za-z0-9][A-Za-z0-9._-]*/g)) {
        const start = open + 1 + (m.index ?? 0)
        out.push({ kind: 'Middleware', name: m[0], line: i, start, end: start + m[0].length })
      }
    }
    for (const m of code.matchAll(KEYED_REF)) {
      const target = targetOf(m[2], kinds[i])
      if (!target) {
        continue
      }
      const start = (m.index ?? 0) + m[0].length - m[3].length
      // The server lowercases domain names, so any casing names the same Domain.
      const name = target === 'Domain' ? m[3].toLowerCase() : m[3]
      out.push({ kind: target, name, line: i, start, end: start + m[3].length })
    }
    for (const m of code.matchAll(SECRET_REF)) {
      const start = (m.index ?? 0) + m[0].indexOf(m[1], 3)
      out.push({ kind: 'Secret', name: m[1], line: i, start, end: start + m[1].length })
    }
  }
  return out
}

export function referenceAt(text: string, line: number, character: number): Reference | undefined {
  return referencesIn(text).find((r) => r.line === line && character >= r.start && character <= r.end)
}

// What the user is typing a reference to, so completion can offer names of that kind.
export function referenceBeingTyped(linePrefix: string, kind?: string): { kind: string; partial: string } | undefined {
  const secret = /\$\{\{\s*secrets\.([A-Za-z0-9._-]*)$/.exec(linePrefix)
  if (secret) {
    return { kind: 'Secret', partial: secret[1] }
  }
  const keyed = new RegExp(String.raw`(?:^|[\s{,]|-\s)(${ANY_REFERENCE_KEY}):\s*["']?([A-Za-z0-9._-]*)$`).exec(linePrefix)
  const target = keyed && targetOf(keyed[1], kind)
  if (target) {
    return { kind: target, partial: keyed[2] }
  }
  return undefined
}

export function appsIn(text: string): ResourceRef[] {
  return resources(text).filter((r) => r.kind === 'Application')
}

// Supports the glob subset manifestGlobs needs: **, *, ? and {a,b}.
export function globToRegExp(glob: string): RegExp {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/'
      re += slash ? '(?:.*/)?' : '.*'
      i += slash ? 2 : 1
    } else if (c === '*') {
      re += '[^/]*'
    } else if (c === '?') {
      re += '[^/]'
    } else if (c === '{') {
      const end = glob.indexOf('}', i)
      if (end < 0) {
        re += '\\{'
        continue
      }
      re += '(?:' + glob.slice(i + 1, end).split(',').map(escape).join('|') + ')'
      i = end
    } else {
      re += escape(c)
    }
  }
  return new RegExp(`(?:^|/)${re}$`)
}

function escape(s: string): string {
  return s.replace(/[.+^$()|[\]\\{}]/g, '\\$&')
}

const DOC_SEPARATOR = /^---[ \t]*(?:#.*)?$/m

export function splitDocuments(text: string): string[] {
  return text
    .split(DOC_SEPARATOR)
    .map((d) => d.replace(/^\r?\n/, ''))
    .filter((d) => d.trim() !== '')
}

// The local documents declaring a resource the export also holds; `whole` when that is every document in the file.
export function documentsMatching(local: string, exported: string): { text: string; whole: boolean } {
  const key = (r: ResourceRef): string => `${r.kind}/${r.name}`
  const wanted = new Set(resources(exported).map(key))
  const docs = splitDocuments(local)
  const kept = docs.filter((d) => resources(d).some((r) => wanted.has(key(r))))
  return { text: kept.map((d) => (d.endsWith('\n') ? d : d + '\n')).join('---\n'), whole: kept.length === docs.length }
}
