// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode'
import { Flavour, ResourceRef, flavourOf, resources } from './manifest'

export interface IndexedFile {
  uri: vscode.Uri
  flavour: Flavour
  resources: ResourceRef[]
}

const INCLUDE = '**/*.{yaml,yml}'
const EXCLUDE = '**/{node_modules,.git,.history,dist,out,vendor}/**'
const MAX_FILES = 5000

// Open documents win over disk, so an unsaved edit is what definition and the checks see.
export class ManifestIndex implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>()
  readonly onDidChange = this.emitter.event
  private files = new Map<string, IndexedFile>()
  private readonly subs: vscode.Disposable[] = []
  private ready: Promise<void> | undefined
  private pending: NodeJS.Timeout | undefined

  constructor() {
    const watcher = vscode.workspace.createFileSystemWatcher(INCLUDE)
    this.subs.push(
      watcher,
      watcher.onDidCreate((u) => this.queue(u)),
      watcher.onDidChange((u) => this.queue(u)),
      watcher.onDidDelete((u) => this.drop(u)),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.languageId === 'yaml' && inWorkspace(e.document.uri)) {
          this.queue(e.document.uri, e.document.getText())
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.ready = undefined
        void this.load()
      }),
    )
  }

  load(): Promise<void> {
    this.ready ??= (async () => {
      const uris = await vscode.workspace.findFiles(INCLUDE, EXCLUDE, MAX_FILES)
      this.files.clear()
      await Promise.all(uris.map((u) => this.read(u)))
      this.emitter.fire()
    })()
    return this.ready
  }

  all(): IndexedFile[] {
    return [...this.files.values()].sort((a, b) => a.uri.path.localeCompare(b.uri.path))
  }

  async find(kind: string, name: string): Promise<vscode.Location[]> {
    await this.load()
    const out: vscode.Location[] = []
    for (const f of this.files.values()) {
      for (const r of f.resources) {
        if (r.name === name && (r.kind === kind || (kind === 'Secret' && r.kind === 'SealedSecret'))) {
          out.push(new vscode.Location(f.uri, new vscode.Position(r.line, 0)))
        }
      }
    }
    return out
  }

  async declared(kind: string): Promise<Set<string>> {
    await this.load()
    const out = new Set<string>()
    for (const f of this.files.values()) {
      for (const r of f.resources) {
        if (r.kind === kind || (kind === 'Secret' && r.kind === 'SealedSecret')) {
          out.add(r.name)
        }
      }
    }
    return out
  }

  private queue(uri: vscode.Uri, text?: string): void {
    void this.read(uri, text).then(() => {
      clearTimeout(this.pending)
      this.pending = setTimeout(() => this.emitter.fire(), 250)
    })
  }

  private drop(uri: vscode.Uri): void {
    if (this.files.delete(uri.toString())) {
      this.emitter.fire()
    }
  }

  private async read(uri: vscode.Uri, text?: string): Promise<void> {
    if (EXCLUDED.test(uri.path)) {
      return
    }
    try {
      text ??=
        vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString())?.getText() ??
        new TextDecoder().decode(await vscode.workspace.fs.readFile(uri))
    } catch {
      this.files.delete(uri.toString())
      return
    }
    const flavour = flavourOf(text)
    if (flavour === 'manifest' || flavour === 'pipeline') {
      this.files.set(uri.toString(), { uri, flavour, resources: resources(text) })
    } else {
      this.files.delete(uri.toString())
    }
  }

  dispose(): void {
    clearTimeout(this.pending)
    this.subs.forEach((s) => s.dispose())
    this.emitter.dispose()
  }
}

// Live exports, diffs and untitled buffers are not manifest files, on disk or on a virtual file system.
export function inWorkspace(uri: vscode.Uri): boolean {
  return uri.scheme === 'file' || !!vscode.workspace.getWorkspaceFolder(uri)
}

const EXCLUDED = /\/(node_modules|\.git|\.history|dist|out|vendor)\//
