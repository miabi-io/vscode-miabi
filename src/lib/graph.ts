// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import { referencesIn, resources } from './manifest'
import { FieldDiff } from './plan'

export type NodeStatus = 'synced' | 'out_of_sync' | 'missing' | 'orphaned'
// Where a referenced resource that no file in scope declares was found.
export type External = 'workspace' | 'unresolved' | 'unknown'

export interface GraphNode {
  key: string
  kind: string
  name: string
  file?: string
  line?: number
  external?: External
  status?: NodeStatus
  health?: string
  url?: string
  liveId?: number
  fields?: FieldDiff[]
}

export interface GraphEdge {
  from: string
  to: string
  type: string
}

export interface Graph {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

export interface SourceFile {
  file: string
  text: string
}

export interface TopologyNode {
  key: string
  kind: string
  name: string
  status: NodeStatus
  live_id?: number
  health?: string
  url?: string
  fields?: FieldDiff[]
}

export interface Topology {
  nodes: TopologyNode[] | null
  edges: GraphEdge[] | null
  error?: string
  live?: boolean
}

// The edge names the server uses (declarative/edges.go), so a graph reads the same in the console and the editor.
const EDGE_TYPES: Record<string, string> = {
  'Application>Volume': 'mount',
  'Application>Config': 'config',
  'Application>Stack': 'stack',
  'Application>Registry': 'registry',
  'Application>GitRepository': 'repository',
  'Application>Database': 'database',
  'Application>Secret': 'secret',
  'Application>Application': 'app-ref',
  'Route>Application': 'route',
  'Route>Middleware': 'middleware',
  'Route>Domain': 'domain',
  'Route>Certificate': 'certificate',
  'Domain>Certificate': 'certificate',
  'Certificate>Domain': 'issued-for',
  'Certificate>Secret': 'secret',
  'CronJob>Application': 'schedule',
  'CronJob>Registry': 'registry',
  'Job>Application': 'run',
  'Job>Registry': 'registry',
  'GitSource>GitRepository': 'repository',
  'GitRepository>Secret': 'secret',
}

export function edgeType(from: string, to: string): string {
  const target = to === 'SealedSecret' ? 'Secret' : to
  return EDGE_TYPES[`${from}>${target}`] ?? target.toLowerCase()
}

export interface Document {
  text: string
  startLine: number
}

export function documents(text: string): Document[] {
  const out: Document[] = []
  const lines = text.split(/\r?\n/)
  let start = 0
  for (let i = 0; i <= lines.length; i++) {
    if (i === lines.length || /^---[ \t]*(#.*)?$/.test(lines[i])) {
      const body = lines.slice(start, i).join('\n')
      if (body.trim() !== '') {
        out.push({ text: body, startLine: start })
      }
      start = i + 1
    }
  }
  return out
}

const TEMPLATE_REF = /\{\{[-\s]*\.(databases|secrets|applications)\.([A-Za-z0-9_-]+)/g
const TEMPLATE_KINDS: Record<string, string> = { databases: 'Database', secrets: 'Secret', applications: 'Application' }
const STACK = /^\s+stack:\s*["']?([A-Za-z0-9][A-Za-z0-9._-]*)["']?\s*(#.*)?$/
const HOSTS_FLOW = /^\s*hosts:\s*\[([^\]]*)\]/
const HOSTS_BLOCK = /^(\s*)hosts:\s*(#.*)?$/
const HOST_ITEM = /^(\s*)-\s*["']?([A-Za-z0-9*][A-Za-z0-9.*-]*)["']?\s*(#.*)?$/

interface Ref {
  kind: string
  name: string
}

function refsOf(kind: string, text: string): Ref[] {
  const out: Ref[] = referencesIn(text).map((r) => ({ kind: r.kind, name: r.name }))
  for (const m of text.matchAll(TEMPLATE_REF)) {
    out.push({ kind: TEMPLATE_KINDS[m[1]], name: m[2] })
  }
  if (kind === 'Application') {
    for (const line of text.split('\n')) {
      const s = STACK.exec(line)
      if (s) {
        out.push({ kind: 'Stack', name: s[1] })
      }
    }
  }
  return out
}

export function hostsOf(text: string): string[] {
  const out: string[] = []
  let indent: number | undefined
  for (const line of text.split('\n')) {
    const code = line.replace(/(^|\s)#.*$/, '')
    if (indent !== undefined) {
      const item = HOST_ITEM.exec(code)
      if (item && item[1].length >= indent) {
        out.push(item[2])
        continue
      }
      if (code.trim() !== '') {
        indent = undefined
      }
    }
    const block = HOSTS_BLOCK.exec(code)
    if (block) {
      indent = block[1].length
      continue
    }
    const flow = HOSTS_FLOW.exec(code)
    if (flow) {
      out.push(...flow[1].split(',').map((h) => h.trim().replace(/^["']|["']$/g, '')).filter(Boolean))
    }
  }
  return out
}

function matchDomain(host: string, domains: string[]): string | undefined {
  const h = host.trim().toLowerCase().replace(/\.$/, '')
  let best: string | undefined
  for (const d of domains) {
    const dn = d.toLowerCase()
    if ((h === dn || h.endsWith('.' + dn)) && dn.length > (best?.length ?? 0)) {
      best = d
    }
  }
  return best
}

// Unlike the server, a reference to something no file declares becomes an external node: that is what a reader wants to see.
export function localGraph(files: SourceFile[]): Graph {
  interface Declared extends GraphNode {
    text: string
  }
  const declared: Declared[] = []
  for (const f of files) {
    for (const doc of documents(f.text)) {
      const r = resources(doc.text)[0]
      if (r && r.kind !== 'Project') {
        declared.push({ key: `${r.kind}/${r.name}`, kind: r.kind, name: r.name, file: f.file, line: doc.startLine + r.line, text: doc.text })
      }
    }
  }
  const nodes = new Map<string, GraphNode>()
  for (const d of declared) {
    if (!nodes.has(d.key)) {
      nodes.set(d.key, { key: d.key, kind: d.kind, name: d.name, file: d.file, line: d.line })
    }
  }
  const resolve = (kind: string, name: string): string => {
    if (kind === 'Secret' && !nodes.has(`Secret/${name}`) && nodes.has(`SealedSecret/${name}`)) {
      return `SealedSecret/${name}`
    }
    return `${kind}/${name}`
  }
  const domains = declared.filter((d) => d.kind === 'Domain').map((d) => d.name)
  const edges: GraphEdge[] = []
  const seen = new Set<string>()
  const add = (from: Declared, kind: string, name: string): void => {
    const to = resolve(kind, name)
    if (to === from.key) {
      return
    }
    const id = `${from.key}>${to}`
    if (seen.has(id)) {
      return
    }
    seen.add(id)
    if (!nodes.has(to)) {
      nodes.set(to, { key: to, kind: to.slice(0, to.indexOf('/')), name, external: 'unknown' })
    }
    edges.push({ from: from.key, to, type: edgeType(from.kind, nodes.get(to)!.kind) })
  }
  for (const d of declared) {
    for (const r of refsOf(d.kind, d.text)) {
      add(d, r.kind, r.name)
    }
    if (d.kind === 'Route') {
      for (const h of hostsOf(d.text)) {
        const dom = matchDomain(h, domains)
        if (dom) {
          add(d, 'Domain', dom)
        }
      }
    }
  }
  return { nodes: [...nodes.values()], edges }
}

// Live status is layered onto the local graph; edges only the server knows (it resolves more) are added too.
export function withTopology(graph: Graph, topo: Topology): Graph {
  const byKey = new Map((topo.nodes ?? []).map((n) => [n.key, n]))
  const nodes = graph.nodes.map((n) => {
    const t = byKey.get(n.key)
    if (!t) {
      return n
    }
    return { ...n, status: t.status, health: t.health || undefined, url: t.url || undefined, liveId: t.live_id || undefined, fields: t.fields?.length ? t.fields : undefined }
  })
  const keys = new Set(nodes.map((n) => n.key))
  for (const t of topo.nodes ?? []) {
    if (!keys.has(t.key)) {
      nodes.push(fromTopology(t))
      keys.add(t.key)
    }
  }
  const seen = new Set(graph.edges.map((e) => `${e.from}>${e.to}`))
  const edges = [...graph.edges]
  for (const e of topo.edges ?? []) {
    if (!seen.has(`${e.from}>${e.to}`) && keys.has(e.from) && keys.has(e.to)) {
      seen.add(`${e.from}>${e.to}`)
      edges.push(e)
    }
  }
  return { nodes, edges }
}

export function fromTopology(t: TopologyNode): GraphNode {
  return {
    key: t.key,
    kind: t.kind,
    name: t.name,
    status: t.status,
    health: t.health || undefined,
    url: t.url || undefined,
    liveId: t.live_id || undefined,
    fields: t.fields?.length ? t.fields : undefined,
  }
}

export function topologyGraph(topo: Topology): Graph {
  return withTopology({ nodes: [], edges: [] }, topo)
}

// Mirrors the console's resourceRoute, so "Open in Miabi" lands on the same page as the GitOps view.
export function consolePath(kind: string, liveId?: number): string | undefined {
  const detail: Record<string, string> = { Application: 'apps', Database: 'databases', Volume: 'volumes', Stack: 'stacks', Route: 'routes' }
  const list: Record<string, string> = { Domain: 'domains', Certificate: 'certificates', Secret: 'secrets', SealedSecret: 'secrets', CronJob: 'jobs', Job: 'jobs', Config: 'configs' }
  if (detail[kind]) {
    return liveId ? `${detail[kind]}/${liveId}` : undefined
  }
  return list[kind]
}

export function counts(graph: Graph): Record<NodeStatus, number> {
  const out: Record<NodeStatus, number> = { synced: 0, out_of_sync: 0, missing: 0, orphaned: 0 }
  for (const n of graph.nodes) {
    if (n.status) {
      out[n.status]++
    }
  }
  return out
}

export const NODE_WIDTH = 230
export const NODE_HEIGHT = 58
const LAYER_GAP = { LR: 110, TB: 64 }
const ROW_GAP = { LR: 26, TB: 30 }

const KIND_ORDER = [
  'GitSource', 'Route', 'CronJob', 'Job', 'Application', 'Stack', 'Database', 'DatabaseInstance', 'Volume', 'Config', 'Secret',
  'SealedSecret', 'Registry', 'GitRepository', 'Middleware', 'Domain', 'Certificate',
]

export interface Position {
  x: number
  y: number
  layer: number
}

export type Direction = 'LR' | 'TB'

export interface Layout {
  direction: Direction
  positions: Record<string, Position>
  width: number
  height: number
}

// A small layered layout (longest path, then barycentre sweeps): graphs here are tens of nodes, not thousands.
export function layout(graph: Graph, direction: Direction = 'LR'): Layout {
  const keys = graph.nodes.map((n) => n.key)
  const kindOf = new Map(graph.nodes.map((n) => [n.key, n.kind]))
  const out = new Map<string, string[]>(keys.map((k) => [k, []]))
  const inc = new Map<string, string[]>(keys.map((k) => [k, []]))
  for (const e of graph.edges) {
    if (out.has(e.from) && inc.has(e.to)) {
      out.get(e.from)!.push(e.to)
      inc.get(e.to)!.push(e.from)
    }
  }

  const back = new Set<string>()
  const state = new Map<string, number>()
  const visit = (k: string): void => {
    state.set(k, 1)
    for (const t of out.get(k)!) {
      if (state.get(t) === 1) {
        back.add(`${k}>${t}`)
      } else if (!state.has(t)) {
        visit(t)
      }
    }
    state.set(k, 2)
  }
  const rank = (k: string): number => {
    const i = KIND_ORDER.indexOf(kindOf.get(k) ?? '')
    return i < 0 ? KIND_ORDER.length : i
  }
  const byKind = (a: string, b: string): number => rank(a) - rank(b) || a.localeCompare(b)
  for (const k of [...keys].sort(byKind)) {
    if (!state.has(k)) {
      visit(k)
    }
  }

  const layer = new Map<string, number>()
  const depth = (k: string): number => {
    const hit = layer.get(k)
    if (hit !== undefined) {
      return hit
    }
    layer.set(k, 0)
    let d = 0
    for (const p of inc.get(k)!) {
      if (!back.has(`${p}>${k}`)) {
        d = Math.max(d, depth(p) + 1)
      }
    }
    layer.set(k, d)
    return d
  }
  keys.forEach(depth)

  const isolated = keys.filter((k) => out.get(k)!.length === 0 && inc.get(k)!.length === 0)
  const isolatedSet = new Set(isolated)
  const layers: string[][] = []
  for (const k of keys.filter((k) => !isolatedSet.has(k)).sort(byKind)) {
    const l = layer.get(k)!
    ;(layers[l] ??= []).push(k)
  }
  for (let i = 0; i < layers.length; i++) {
    layers[i] ??= []
  }

  const order = new Map<string, number>()
  const index = (): void => layers.forEach((l) => l.forEach((k, i) => order.set(k, i)))
  index()
  const centre = (k: string, neighbours: string[]): number => {
    const placed = neighbours.filter((n) => order.has(n))
    return placed.length ? placed.reduce((s, n) => s + order.get(n)!, 0) / placed.length : order.get(k)!
  }
  for (let sweep = 0; sweep < 4; sweep++) {
    const down = sweep % 2 === 0
    const seq = down ? layers.slice(1) : layers.slice(0, -1).reverse()
    for (const l of seq) {
      const bary = new Map(l.map((k) => [k, centre(k, down ? inc.get(k)! : out.get(k)!)]))
      l.sort((a, b) => bary.get(a)! - bary.get(b)! || byKind(a, b))
      index()
    }
  }

  // Layers advance along the main axis; nodes of one layer spread across the other.
  const along = direction === 'LR' ? NODE_WIDTH + LAYER_GAP.LR : NODE_HEIGHT + LAYER_GAP.TB
  const across = direction === 'LR' ? NODE_HEIGHT + ROW_GAP.LR : NODE_WIDTH + ROW_GAP.TB
  const place = (main: number, cross: number): { x: number; y: number } =>
    direction === 'LR' ? { x: main, y: cross } : { x: cross, y: main }
  const widest = Math.max(0, ...layers.map((l) => l.length))
  const positions: Record<string, Position> = {}
  layers.forEach((l, li) => {
    const offset = ((widest - l.length) * across) / 2
    l.forEach((k, i) => {
      positions[k] = { ...place(li * along, offset + i * across), layer: li }
    })
  })
  // Unconnected resources sit apart from the graph instead of stretching its first layer.
  const perRow = direction === 'LR' ? Math.max(1, layers.length, Math.min(isolated.length, 4)) : Math.max(1, widest, Math.min(isolated.length, 3))
  const below = Object.values(positions).reduce((m, p) => Math.max(m, p.y + NODE_HEIGHT), 0)
  const top = below ? below + ROW_GAP.LR * 2 : 0
  isolated.sort(byKind).forEach((k, i) => {
    positions[k] = { x: (i % perRow) * (NODE_WIDTH + ROW_GAP.TB), y: top + Math.floor(i / perRow) * (NODE_HEIGHT + ROW_GAP.LR), layer: -1 }
  })

  const xs = Object.values(positions)
  const width = xs.length ? Math.max(...xs.map((p) => p.x)) + NODE_WIDTH : 0
  const height = xs.length ? Math.max(...xs.map((p) => p.y)) + NODE_HEIGHT : 0
  return { direction, positions, width, height }
}

// The resource whose document holds the line, for following the editor's cursor in the graph.
export function nodeAtLine(graph: Graph, file: string, line: number, text: string): string | undefined {
  const doc = documents(text).find((d, i, all) => line >= d.startLine && (i === all.length - 1 || line < all[i + 1].startLine))
  if (!doc) {
    return undefined
  }
  const r = resources(doc.text)[0]
  const key = r ? `${r.kind}/${r.name}` : undefined
  return graph.nodes.some((n) => n.key === key && n.file === file) ? key : undefined
}
