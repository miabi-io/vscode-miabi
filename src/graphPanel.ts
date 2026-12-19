// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode'
import { ManifestIndex, inWorkspace } from './lib/index'
import { LiveIndex, MiabiState, consoleUrl, liveKindOf } from './lib/live'
import { showCliError } from './lib/errors'
import {
  Graph,
  GraphNode,
  Topology,
  consolePath,
  counts,
  layout,
  localGraph,
  nodeAtLine,
  topologyGraph,
  withTopology,
} from './lib/graph'
import { isManifest } from './lib/manifest'
import { Runner, cleanError } from './lib/run'

// The web build passes a runner without a CLI and sets web, so the graph shows the manifests alone.
export interface GraphHub {
  cli: Runner
  index: ManifestIndex
  live: LiveIndex
  state: MiabiState
  web?: boolean
}

export type Scope = 'file' | 'folder'

type Target = { mode: 'manifest'; uri: vscode.Uri; scope: Scope } | { mode: 'gitops'; id: number; name: string }

type Live =
  | { state: 'off'; message: string }
  | { state: 'loading' }
  | { state: 'ok'; topo: Topology; stale: boolean }
  | { state: 'error'; message: string }

interface Outgoing extends GraphNode {
  actions: string[]
}

export class GraphPanel implements vscode.Disposable {
  private static current: GraphPanel | undefined

  private readonly panel: vscode.WebviewPanel
  private readonly subs: vscode.Disposable[] = []
  private target: Target
  private graph: Graph = { nodes: [], edges: [] }
  private live: Live = { state: 'off', message: '' }
  private liveToken = 0
  private pending: NodeJS.Timeout | undefined
  private files: string[] = []
  private stateSeen = ''

  static show(hub: GraphHub, extensionUri: vscode.Uri, target: Target): void {
    if (GraphPanel.current) {
      GraphPanel.current.retarget(target)
      GraphPanel.current.panel.reveal(vscode.ViewColumn.Beside, true)
      return
    }
    GraphPanel.current = new GraphPanel(hub, extensionUri, target)
  }

  private constructor(
    private readonly hub: GraphHub,
    private readonly extensionUri: vscode.Uri,
    target: Target,
  ) {
    this.target = target
    this.panel = vscode.window.createWebviewPanel(
      'miabi.graph',
      'Resource graph',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')] },
    )
    this.panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'graph.svg')
    this.panel.webview.html = this.html()
    this.subs.push(
      this.panel.onDidDispose(() => this.dispose()),
      this.panel.webview.onDidReceiveMessage((m) => void this.receive(m)),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (this.inScope(e.document.uri)) {
          this.soon(() => void this.build())
        }
      }),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (this.inScope(doc.uri)) {
          void this.refreshLive()
        }
      }),
      hub.index.onDidChange(() => {
        if (this.target.mode === 'manifest' && this.target.scope === 'folder') {
          this.soon(() => void this.build())
        }
      }),
      hub.state.onDidChange(() => {
        const s = hub.state
        const seen = `${s.key}|${s.reach}|${s.cliVersion ?? ''}`
        if (seen !== this.stateSeen) {
          this.stateSeen = seen
          void this.refreshLive()
        }
      }),
      vscode.window.onDidChangeTextEditorSelection((e) => this.follow(e.textEditor)),
      vscode.window.onDidChangeActiveTextEditor((ed) => ed && this.follow(ed)),
    )
    void this.start()
  }

  private async start(): Promise<void> {
    await this.build()
    await this.refreshLive()
  }

  private retarget(target: Target): void {
    this.target = target
    this.live = { state: 'off', message: '' }
    void this.start()
  }

  private soon(fn: () => void): void {
    clearTimeout(this.pending)
    this.pending = setTimeout(fn, 300)
  }

  private inScope(uri: vscode.Uri): boolean {
    const t = this.target
    if (t.mode !== 'manifest' || uri.scheme !== t.uri.scheme) {
      return false
    }
    return t.scope === 'file' ? uri.toString() === t.uri.toString() : uri.toString().startsWith(folderPrefix(t.uri))
  }

  private async sources(): Promise<{ file: string; text: string }[]> {
    const t = this.target
    if (t.mode !== 'manifest') {
      return []
    }
    let uris: vscode.Uri[] = [t.uri]
    if (t.scope === 'folder') {
      await this.hub.index.load()
      uris = this.hub.index
        .all()
        .filter((f) => f.flavour === 'manifest' && this.inScope(f.uri))
        .map((f) => f.uri)
      if (!uris.some((u) => u.toString() === t.uri.toString())) {
        uris.unshift(t.uri)
      }
    }
    const out: { file: string; text: string }[] = []
    for (const uri of uris) {
      const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString())
      try {
        out.push({ file: uri.toString(), text: open?.getText() ?? new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)) })
      } catch {
        continue
      }
    }
    return out
  }

  private async build(): Promise<void> {
    const src = await this.sources()
    this.files = src.map((s) => s.file)
    const local = this.target.mode === 'manifest' ? localGraph(src) : { nodes: [], edges: [] }
    let graph = local
    if (this.live.state === 'ok') {
      graph = this.target.mode === 'manifest' ? withTopology(local, this.live.topo) : topologyGraph(this.live.topo)
    }
    this.graph = await this.resolveExternal(graph)
    this.post()
  }

  // Undeclared references are checked against the workspace, so a missing one stands out from one that exists elsewhere.
  private async resolveExternal(graph: Graph): Promise<Graph> {
    if (!this.hub.live.available) {
      return graph
    }
    const nodes = await Promise.all(
      graph.nodes.map(async (n) => {
        if (!n.external) {
          return n
        }
        const kind = liveKindOf(n.kind)
        const names = kind ? await this.hub.live.names(kind) : undefined
        return names ? { ...n, external: names.has(n.name) ? ('workspace' as const) : ('unresolved' as const) } : n
      }),
    )
    return { ...graph, nodes }
  }

  private async refreshLive(): Promise<void> {
    const token = ++this.liveToken
    const s = this.hub.state
    if (this.hub.web) {
      this.live = { state: 'off', message: 'Live status needs the miabi CLI, in desktop VS Code or a remote workspace.' }
    } else if (!s.cliVersion) {
      this.live = { state: 'off', message: 'Install the miabi CLI for live status.' }
    } else if (!s.current || s.reach === 'signed-out') {
      this.live = { state: 'off', message: 'Sign in to Miabi for live status.' }
    } else if (s.reach === 'unreachable') {
      this.live = { state: 'off', message: 'Server unreachable: showing the manifests only.' }
    } else if (s.reach !== 'ok') {
      return
    }
    if (s.reach !== 'ok' || !s.cliVersion) {
      await this.build()
      return
    }
    const t = this.target
    if (t.mode === 'manifest' && this.files.length === 0) {
      await this.build()
      return
    }
    this.live = { state: 'loading' }
    this.post()
    const res = await this.topology(t.mode === 'gitops' ? ['gitops', 'topology', String(t.id)] : ['topology', ...this.files.flatMap((f) => ['-f', diskPath(f)])])
    if (token !== this.liveToken) {
      return
    }
    if ('topo' in res) {
      this.live = { state: 'ok', topo: res.topo, stale: vscode.workspace.textDocuments.some((d) => d.isDirty && this.inScope(d.uri)) }
    } else if (t.mode === 'manifest' && this.files.length > 1 && /invalid manifest/i.test(res.message)) {
      // One broken file would blank the whole folder, so each file is asked on its own and the broken ones are named.
      const parts = await Promise.all(this.files.map(async (f) => ({ f, res: await this.topology(['topology', '-f', diskPath(f)]) })))
      if (token !== this.liveToken) {
        return
      }
      const merged: Topology = { nodes: [], edges: [] }
      const broken: string[] = []
      for (const { f, res: r } of parts) {
        if ('topo' in r) {
          merged.nodes!.push(...(r.topo.nodes ?? []))
          merged.edges!.push(...(r.topo.edges ?? []))
        } else {
          broken.push(`${baseName(vscode.Uri.parse(f))}: ${r.message}`)
        }
      }
      merged.error = broken.join(' · ')
      this.live = { state: 'ok', topo: merged, stale: false }
    } else {
      this.live = { state: 'error', message: res.message }
    }
    await this.build()
  }

  private async topology(args: string[]): Promise<{ topo: Topology } | { message: string }> {
    const t = this.target
    const res = await this.hub.cli.run([...args, '--output', 'json'], { cwd: t.mode === 'manifest' ? parentOf(t.uri).fsPath : undefined })
    if (res.code !== 0) {
      const msg = cleanError(res)
        .split('\n')[0]
        .replace(/^✗\s*/, '')
        .replace(/^[A-Z_]+:\s*/, '')
      if (/unknown command/i.test(msg)) {
        return { message: 'Update the miabi CLI for live status.' }
      }
      if (/404|not found/i.test(msg) && t.mode === 'manifest') {
        return { message: 'This Miabi server is too old for live status in the graph.' }
      }
      return { message: msg }
    }
    try {
      return { topo: JSON.parse(res.stdout) as Topology }
    } catch {
      return { message: 'Unreadable answer from the miabi CLI.' }
    }
  }

  private follow(editor: vscode.TextEditor): void {
    const doc = editor.document
    if (!this.inScope(doc.uri) || !isManifest(doc)) {
      return
    }
    const key = nodeAtLine(this.graph, doc.uri.toString(), editor.selection.active.line, doc.getText())
    if (key) {
      void this.panel.webview.postMessage({ type: 'select', key })
    }
  }

  private actionsOf(n: GraphNode): string[] {
    const out: string[] = []
    if (n.file !== undefined) {
      out.push('open')
    }
    if (n.kind === 'Application' && n.file !== undefined && !this.hub.web) {
      out.push('deploy')
      if (n.status && n.status !== 'missing') {
        out.push('compare')
      }
    }
    if (n.url) {
      out.push('url')
    }
    if (n.status && n.status !== 'missing' && consolePath(n.kind, n.liveId)) {
      out.push('console')
    }
    if (this.target.mode === 'gitops' && n.file === undefined) {
      out.push('find')
    }
    return out
  }

  private title(): string {
    const t = this.target
    if (t.mode === 'gitops') {
      return `GitOps project ${t.name}`
    }
    if (t.scope === 'file') {
      return baseName(t.uri)
    }
    const dir = parentOf(t.uri)
    const folder = vscode.workspace.getWorkspaceFolder(dir)
    if (folder && withSlash(folder.uri.toString()) === folderPrefix(t.uri)) {
      return `${folder.name}/`
    }
    return `${(folder && vscode.workspace.asRelativePath(dir, false)) || baseName(dir)}/`
  }

  private post(): void {
    const t = this.target
    this.panel.title = t.mode === 'gitops' ? `Graph: ${t.name}` : `Graph: ${baseName(t.uri)}`
    const nodes: Outgoing[] = this.graph.nodes.map((n) => ({ ...n, actions: this.actionsOf(n) }))
    const live =
      this.live.state === 'ok'
        ? { state: 'ok', message: this.live.topo.error || (this.live.stale ? 'Live status reflects the saved files.' : '') }
        : this.live
    void this.panel.webview.postMessage({
      type: 'graph',
      title: this.title(),
      mode: t.mode,
      scope: t.mode === 'manifest' ? t.scope : undefined,
      nodes,
      edges: this.graph.edges,
      layouts: { LR: layout(this.graph, 'LR'), TB: layout(this.graph, 'TB') },
      counts: counts(this.graph),
      live,
    })
  }

  private node(key: unknown): GraphNode | undefined {
    return this.graph.nodes.find((n) => n.key === key)
  }

  private async receive(m: { type: string; key?: string; action?: string; scope?: Scope; focus?: boolean }): Promise<void> {
    switch (m.type) {
      case 'ready':
        this.post()
        return
      case 'refresh':
        await this.refreshLive()
        return
      case 'scope':
        if (this.target.mode === 'manifest' && (m.scope === 'file' || m.scope === 'folder')) {
          this.target = { ...this.target, scope: m.scope }
          await this.start()
        }
        return
      case 'reveal': {
        const n = this.node(m.key)
        if (n?.file !== undefined) {
          await this.reveal(n, !m.focus)
        }
        return
      }
      case 'action':
        await this.act(m.action ?? '', this.node(m.key))
    }
  }

  private async reveal(n: GraphNode, preserveFocus: boolean): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(n.file!))
    const visible = vscode.window.visibleTextEditors.find((e) => e.document === doc)
    const pos = new vscode.Position(n.line ?? 0, 0)
    const editor = await vscode.window.showTextDocument(doc, {
      viewColumn: visible?.viewColumn ?? vscode.ViewColumn.One,
      preserveFocus,
      selection: new vscode.Range(pos, pos),
    })
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport)
  }

  private async act(action: string, n: GraphNode | undefined): Promise<void> {
    if (!n) {
      return
    }
    const file = n.file !== undefined ? vscode.Uri.parse(n.file) : undefined
    switch (action) {
      case 'open':
        await this.reveal(n, false)
        return
      case 'deploy':
        await vscode.commands.executeCommand('miabi.deploy', n.name, file)
        await this.refreshLive()
        return
      case 'compare':
        await vscode.commands.executeCommand('miabi.compareWithLive', n.name, file)
        return
      case 'url':
        if (n.url) {
          await vscode.env.openExternal(vscode.Uri.parse(n.url))
        }
        return
      case 'console': {
        const url = consoleUrl(this.hub.state, consolePath(n.kind, n.liveId) ?? '')
        if (url) {
          await vscode.env.openExternal(url)
        }
        return
      }
      case 'find': {
        const found = await this.hub.index.find(n.kind, n.name)
        if (!found.length) {
          void vscode.window.showInformationMessage(`No manifest in this folder declares ${n.kind} ${n.name}.`)
          return
        }
        await vscode.window.showTextDocument(found[0].uri, { selection: found[0].range })
      }
    }
  }

  private html(): string {
    const webview = this.panel.webview
    const media = (f: string): vscode.Uri => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', f))
    const nonce = [...Array(32)].map(() => Math.floor(Math.random() * 36).toString(36)).join('')
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; img-src ${webview.cspSource} data:; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${media('graph.css')}">
<title>Resource graph</title>
</head>
<body>
<header id="bar"></header>
<main id="stage"><svg id="canvas" xmlns="http://www.w3.org/2000/svg"><g id="world"></g></svg><aside id="side" hidden></aside></main>
<script nonce="${nonce}" src="${media('graph.js')}"></script>
</body>
</html>`
  }

  dispose(): void {
    GraphPanel.current = undefined
    clearTimeout(this.pending)
    this.subs.forEach((s) => s.dispose())
    this.panel.dispose()
  }
}

export async function showGraph(hub: GraphHub, extensionUri: vscode.Uri, uri?: vscode.Uri): Promise<void> {
  const target = uri ?? vscode.window.activeTextEditor?.document.uri
  const doc = target ? await vscode.workspace.openTextDocument(target) : undefined
  if (!doc || !inWorkspace(doc.uri) || !isManifest(doc)) {
    void vscode.window.showWarningMessage('Open a miabi.io/v1 manifest to see its resource graph.')
    return
  }
  GraphPanel.show(hub, extensionUri, { mode: 'manifest', uri: doc.uri, scope: 'file' })
}

interface GitSourceItem {
  id: number
  name: string
}

export async function showGitOpsGraph(hub: GraphHub, extensionUri: vscode.Uri, arg?: unknown): Promise<void> {
  // The tree passes its item from a click and its node from the context menu.
  let src = ((arg as { data?: GitSourceItem } | undefined)?.data ?? arg) as GitSourceItem | undefined
  if (!src?.id) {
    let list: GitSourceItem[]
    try {
      list = await hub.cli.json<GitSourceItem[]>(['gitops', 'ls'])
    } catch (err) {
      showCliError(hub.state, (err as Error).message)
      return
    }
    if (!list?.length) {
      void vscode.window.showInformationMessage('This workspace has no GitOps projects.')
      return
    }
    src = (await vscode.window.showQuickPick(list.map((s) => ({ label: s.name, s })), { title: 'GitOps project' }))?.s
  }
  if (src) {
    GraphPanel.show(hub, extensionUri, { mode: 'gitops', id: src.id, name: src.name })
  }
}

// Files are keyed by URI, so the graph works on remote and virtual file systems; the CLI still needs a disk path.
function diskPath(key: string): string {
  return vscode.Uri.parse(key).fsPath
}

function parentOf(uri: vscode.Uri): vscode.Uri {
  return vscode.Uri.joinPath(uri, '..')
}

function folderPrefix(uri: vscode.Uri): string {
  return withSlash(parentOf(uri).toString())
}

// A workspace root can have the path "/", which already ends in the separator.
function withSlash(uri: string): string {
  return uri.endsWith('/') ? uri : `${uri}/`
}

function baseName(uri: vscode.Uri): string {
  return uri.path.split('/').filter(Boolean).pop() ?? uri.path
}
