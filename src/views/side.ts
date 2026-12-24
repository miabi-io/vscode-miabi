// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode'
import { IndexedFile, ManifestIndex } from '../lib/index'
import { ContextView, MiabiState } from '../lib/live'
import { ResourceRef } from '../lib/manifest'

export class ContextsTree implements vscode.TreeDataProvider<ContextView>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>()
  readonly onDidChangeTreeData = this.emitter.event
  private readonly sub: vscode.Disposable

  constructor(private readonly state: MiabiState) {
    this.sub = state.onDidChange(() => this.emitter.fire())
  }

  getTreeItem(c: ContextView): vscode.TreeItem {
    const item = new vscode.TreeItem(c.name)
    let host = c.server
    try {
      host = new URL(c.server).host
    } catch {
      host = c.server
    }
    item.description = [c.workspace, c.name === host ? '' : host].filter(Boolean).join(' · ')
    item.tooltip = new vscode.MarkdownString(
      [`**${c.name}**`, `Server: ${c.server}`, c.user && `User: ${c.user}`, c.workspace && `Workspace: ${c.workspace}`, c.app && `Default app: ${c.app}`]
        .filter(Boolean)
        .join('  \n'),
    )
    item.iconPath = new vscode.ThemeIcon(c.current ? 'pass-filled' : 'server')
    item.contextValue = c.current ? 'miabi.context.current' : 'miabi.context'
    if (!c.current) {
      item.command = { title: 'Use context', command: 'miabi.switchContext', arguments: [c] }
    }
    return item
  }

  getChildren(c?: ContextView): ContextView[] {
    return c ? [] : this.state.contexts
  }

  dispose(): void {
    this.sub.dispose()
    this.emitter.dispose()
  }
}

export type ManifestNode = { file: IndexedFile } | { file: IndexedFile; resource: ResourceRef }

export class ManifestsTree implements vscode.TreeDataProvider<ManifestNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>()
  readonly onDidChangeTreeData = this.emitter.event
  private readonly sub: vscode.Disposable

  constructor(private readonly index: ManifestIndex) {
    this.sub = index.onDidChange(() => this.emitter.fire())
  }

  getTreeItem(n: ManifestNode): vscode.TreeItem {
    if ('resource' in n) {
      const r = n.resource
      const item = new vscode.TreeItem(r.name)
      item.description = r.kind
      item.iconPath = new vscode.ThemeIcon(KIND_ICONS[r.kind] ?? 'symbol-object')
      item.command = {
        title: 'Open',
        command: 'vscode.open',
        arguments: [n.file.uri, { selection: new vscode.Range(r.line, 0, r.line, 0) }],
      }
      item.contextValue = `miabi.manifestResource.${r.kind}`
      return item
    }
    const f = n.file
    const item = new vscode.TreeItem(
      vscode.workspace.asRelativePath(f.uri),
      f.resources.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
    )
    item.resourceUri = f.uri
    item.iconPath = new vscode.ThemeIcon(f.flavour === 'pipeline' ? 'play-circle' : 'file-code')
    item.description = f.flavour === 'pipeline' ? 'pipeline' : `${f.resources.length} resource${f.resources.length === 1 ? '' : 's'}`
    item.contextValue = f.flavour === 'pipeline' ? 'miabi.pipelineFile' : 'miabi.manifestFile'
    item.command = { title: 'Open', command: 'vscode.open', arguments: [f.uri] }
    return item
  }

  async getChildren(n?: ManifestNode): Promise<ManifestNode[]> {
    if (!n) {
      await this.index.load()
      return this.index.all().map((file) => ({ file }))
    }
    return 'resource' in n ? [] : n.file.resources.map((resource) => ({ file: n.file, resource }))
  }

  dispose(): void {
    this.sub.dispose()
    this.emitter.dispose()
  }
}

const KIND_ICONS: Record<string, string> = {
  Application: 'rocket',
  Database: 'database',
  DatabaseInstance: 'database',
  Volume: 'server',
  Route: 'globe',
  Domain: 'symbol-namespace',
  Certificate: 'verified',
  Middleware: 'filter',
  Config: 'file-code',
  Secret: 'key',
  SealedSecret: 'lock',
  Registry: 'package',
  Job: 'run',
  CronJob: 'watch',
  Stack: 'layers',
  Project: 'project',
  GitRepository: 'repo',
  GitSource: 'git-merge',
  Pipeline: 'play-circle',
}
