// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode'
import { fieldLine, lensTitle, PlanStore } from './lib/plan'
import { ManifestIndex } from './lib/index'
import { LIVE_SCHEME, LiveIndex, MiabiState, liveKindOf } from './lib/live'
import { appsIn, flavourOf, kindsByLine, referenceAt, referenceBeingTyped, referencesIn, resources } from './lib/manifest'

// Only kinds the CLI can list are checked: a missing Middleware or Registry cannot be told apart from an unlisted one.
const CHECKED = new Set(['Application', 'Secret', 'Volume', 'Config', 'Certificate', 'Domain'])

export const TREE_KIND: Record<string, string> = {
  Application: 'app',
  DatabaseInstance: 'db',
  Volume: 'volume',
  Route: 'route',
  Domain: 'domain',
  Certificate: 'certificate',
  Job: 'job',
  CronJob: 'cronjob',
  Config: 'config',
  Secret: 'secret',
  SealedSecret: 'secret',
  Stack: 'stack',
  Pipeline: 'pipeline',
}

const setting = <T>(key: string, fallback: T): T => vscode.workspace.getConfiguration('miabi').get<T>(key, fallback)

function miabiDoc(doc: vscode.TextDocument): 'manifest' | 'pipeline' | undefined {
  if (doc.languageId !== 'yaml') {
    return undefined
  }
  const f = flavourOf(doc.getText())
  return f === 'manifest' || f === 'pipeline' ? f : undefined
}

async function knownNames(
  kind: string,
  doc: vscode.TextDocument,
  index: ManifestIndex,
  live: LiveIndex,
): Promise<{ local: Set<string>; live: Set<string> | undefined }> {
  const local = new Set(
    resources(doc.getText())
      .filter((r) => r.kind === kind || (kind === 'Secret' && r.kind === 'SealedSecret'))
      .map((r) => r.name),
  )
  for (const n of await index.declared(kind)) {
    local.add(n)
  }
  return { local, live: await live.names(kind) }
}

export class Completion implements vscode.CompletionItemProvider {
  constructor(
    private readonly index: ManifestIndex,
    private readonly live: LiveIndex,
    private readonly state: MiabiState,
  ) {}

  async provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.CompletionItem[]> {
    if (!miabiDoc(doc)) {
      return []
    }
    const typing = referenceBeingTyped(
      doc.lineAt(pos.line).text.slice(0, pos.character),
      kindsByLine(doc.getText().split(/\r?\n/))[pos.line],
    )
    if (!typing) {
      return []
    }
    const names = await knownNames(typing.kind, doc, this.index, this.live)
    const range = new vscode.Range(pos.translate(0, -typing.partial.length), pos)
    const ws = this.state.current?.workspace ?? 'the workspace'
    const out = new Map<string, vscode.CompletionItem>()
    for (const n of names.local) {
      const item = new vscode.CompletionItem(n, vscode.CompletionItemKind.Reference)
      item.detail = `${typing.kind} · declared in a manifest`
      item.range = range
      item.sortText = `0${n}`
      out.set(n, item)
    }
    for (const n of names.live ?? []) {
      const item = out.get(n) ?? new vscode.CompletionItem(n, vscode.CompletionItemKind.Reference)
      item.detail = out.has(n) ? `${typing.kind} · declared and live in ${ws}` : `${typing.kind} · live in ${ws}`
      item.range = range
      item.sortText = `0${n}`
      out.set(n, item)
    }
    return [...out.values()]
  }
}

export class Definition implements vscode.DefinitionProvider {
  constructor(private readonly index: ManifestIndex) {}

  async provideDefinition(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.Location[]> {
    if (!miabiDoc(doc)) {
      return []
    }
    const ref = referenceAt(doc.getText(), pos.line, pos.character)
    if (!ref) {
      return []
    }
    const here = resources(doc.getText())
      .filter((r) => r.name === ref.name && (r.kind === ref.kind || (ref.kind === 'Secret' && r.kind === 'SealedSecret')))
      .map((r) => new vscode.Location(doc.uri, new vscode.Position(r.line, 0)))
    if (here.length) {
      return here
    }
    return this.index.find(ref.kind, ref.name)
  }
}

export class ReferenceCheck implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection('miabi')
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private readonly subs: vscode.Disposable[]

  constructor(
    private readonly index: ManifestIndex,
    private readonly live: LiveIndex,
    private readonly state: MiabiState,
  ) {
    this.subs = [
      vscode.workspace.onDidOpenTextDocument((d) => this.schedule(d)),
      vscode.workspace.onDidChangeTextDocument((e) => this.schedule(e.document)),
      vscode.workspace.onDidCloseTextDocument((d) => this.collection.delete(d.uri)),
      live.onDidChange(() => this.all()),
      index.onDidChange(() => this.all()),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('miabi.checkReferences') && this.all()),
    ]
    this.all()
  }

  all(): void {
    vscode.workspace.textDocuments.forEach((d) => this.schedule(d, 50))
  }

  private schedule(doc: vscode.TextDocument, delay = 600): void {
    const key = doc.uri.toString()
    clearTimeout(this.timers.get(key))
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key)
        void this.check(doc)
      }, delay),
    )
  }

  private async check(doc: vscode.TextDocument): Promise<void> {
    if (doc.isClosed) {
      return
    }
    if (!setting('checkReferences', true) || !miabiDoc(doc)) {
      this.collection.delete(doc.uri)
      return
    }
    const version = doc.version
    const refs = referencesIn(doc.getText()).filter((r) => CHECKED.has(r.kind))
    const cache = new Map<string, Awaited<ReturnType<typeof knownNames>>>()
    const out: vscode.Diagnostic[] = []
    for (const r of refs) {
      let names = cache.get(r.kind)
      if (!names) {
        names = await knownNames(r.kind, doc, this.index, this.live)
        cache.set(r.kind, names)
      }
      if (!names.live || names.local.has(r.name) || names.live.has(r.name)) {
        continue
      }
      const ws = this.state.current?.workspace ?? 'the current workspace'
      const d = new vscode.Diagnostic(
        new vscode.Range(r.line, r.start, r.line, r.end),
        `${r.kind} "${r.name}" does not exist in workspace ${ws}, and no manifest in this folder declares it.`,
        vscode.DiagnosticSeverity.Warning,
      )
      d.source = 'miabi'
      d.code = 'missing-reference'
      out.push(d)
    }
    if (doc.version === version && !doc.isClosed) {
      this.collection.set(doc.uri, out)
    }
  }

  dispose(): void {
    this.timers.forEach((t) => clearTimeout(t))
    this.subs.forEach((s) => s.dispose())
    this.collection.dispose()
  }
}

export class Lenses implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>()
  readonly onDidChangeCodeLenses = this.emitter.event
  private readonly subs: vscode.Disposable[]

  constructor(
    private readonly live: LiveIndex,
    private readonly state: MiabiState,
    private readonly plans: PlanStore,
  ) {
    plans.onDidChange(() => this.emitter.fire())
    this.subs = [
      live.onDidChange(() => this.emitter.fire()),
      state.onDidChange(() => this.emitter.fire()),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('miabi.liveLens') && this.emitter.fire()),
    ]
  }

  async provideCodeLenses(doc: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    const flavour = miabiDoc(doc)
    if (!flavour) {
      return []
    }
    const text = doc.getText()
    const first = new vscode.Range(0, 0, 0, 0)
    if (doc.uri.scheme === LIVE_SCHEME) {
      return [
        new vscode.CodeLens(first, {
          title: '$(save-as) Save to workspace',
          tooltip: 'Write this export to a file, so it can be versioned and applied.',
          command: 'miabi.saveManifest',
          arguments: [doc.uri],
        }),
      ]
    }
    if (flavour === 'pipeline') {
      return this.pipelineLenses(text, first)
    }
    const lenses = [
      new vscode.CodeLens(first, { title: '$(eye) Preview plan', command: 'miabi.previewPlan' }),
      new vscode.CodeLens(first, { title: '$(cloud-upload) Apply', command: 'miabi.apply' }),
      new vscode.CodeLens(first, { title: '$(type-hierarchy) Graph', command: 'miabi.showGraph', arguments: [doc.uri] }),
    ]
    for (const app of appsIn(text)) {
      lenses.push(
        new vscode.CodeLens(new vscode.Range(app.line, 0, app.line, 0), {
          title: `$(rocket) Deploy ${app.name}`,
          tooltip: `Applies this manifest when ${app.name} differs from it, else redeploys ${app.name} as it is.`,
          command: 'miabi.deploy',
          arguments: [app.name, doc.uri],
        }),
      )
    }
    lenses.push(...this.planLenses(doc, text))
    if (setting('liveLens', true) && this.live.available) {
      lenses.push(...(await this.liveLenses(text, doc.uri)))
    }
    return lenses
  }

  private planLenses(doc: vscode.TextDocument, text: string): vscode.CodeLens[] {
    const plan = this.plans.get(doc)
    if (!plan) {
      return []
    }
    const out: vscode.CodeLens[] = []
    for (const r of resources(text)) {
      const change = plan.changes.find((c) => c.kind === r.kind && c.name === r.name && c.action !== 'noop')
      if (!change) {
        continue
      }
      const fields = change.fields ?? []
      out.push(
        new vscode.CodeLens(new vscode.Range(r.line, 0, r.line, 0), {
          title: lensTitle(change),
          tooltip: [`${change.action} ${r.kind} ${r.name}${change.reason ? ` — ${change.reason}` : ''}`, ...fields.map((f) => fieldLine(f, 80))].join('\n'),
          command: 'miabi.showOutput',
        }),
      )
    }
    return out
  }

  private async liveLenses(text: string, uri: vscode.Uri): Promise<vscode.CodeLens[]> {
    const out: vscode.CodeLens[] = []
    const ws = this.state.current?.workspace ?? 'the workspace'
    for (const r of resources(text)) {
      const kind = liveKindOf(r.kind)
      if (!kind) {
        continue
      }
      const res = await this.live.list<{ name: string; status?: string }>(kind)
      if (!res.ok) {
        continue
      }
      const hit = res.items.find((i) => i.name === r.name)
      const range = new vscode.Range(r.line, 0, r.line, 0)
      out.push(
        new vscode.CodeLens(
          range,
          hit
            ? {
                title: `$(pass-filled) live${hit.status ? ' · ' + hit.status : ''}`,
                tooltip: `${r.kind} ${r.name} exists in ${ws}. Open it in the console.`,
                command: 'miabi.openInConsole',
                arguments: [TREE_KIND[r.kind], hit],
              }
            : {
                title: `$(diff-added) not in ${ws} yet`,
                tooltip: 'Applying the manifest creates it. Preview the plan first.',
                command: 'miabi.previewPlan',
              },
        ),
      )
      if (hit && r.kind === 'Application') {
        out.push(
          new vscode.CodeLens(range, {
            title: '$(diff) Compare with live',
            tooltip: `Diff this file against ${r.name} as it runs in ${ws}.`,
            command: 'miabi.compareWithLive',
            arguments: [r.name, uri],
          }),
        )
      }
    }
    return out
  }

  private async pipelineLenses(text: string, first: vscode.Range): Promise<vscode.CodeLens[]> {
    const name = resources(text).find((r) => r.kind === 'Pipeline')?.name
    if (!name || !this.live.available) {
      return []
    }
    const res = await this.live.list<{ id: number; name: string }>('Pipeline')
    if (!res.ok) {
      return []
    }
    const hit = res.items.find((p) => p.name === name)
    const ws = this.state.current?.workspace ?? 'the workspace'
    if (!hit) {
      return [
        new vscode.CodeLens(first, {
          title: `$(info) pipeline ${name} is not set up in ${ws}`,
          tooltip: 'Create it in the console from this repository; Miabi reads this file on each push.',
          command: 'miabi.openInConsole',
          arguments: ['pipelines'],
        }),
      ]
    }
    return [
      new vscode.CodeLens(first, { title: `$(play) Run ${name}`, command: 'miabi.runPipeline', arguments: [name] }),
      new vscode.CodeLens(first, {
        title: '$(history) Runs',
        command: 'miabi.openInConsole',
        arguments: ['pipeline', hit],
      }),
    ]
  }

  dispose(): void {
    this.subs.forEach((s) => s.dispose())
    this.emitter.dispose()
  }
}
