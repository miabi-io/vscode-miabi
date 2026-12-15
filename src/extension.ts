// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as path from 'path'
import * as vscode from 'vscode'
import { apply, channel, previewPlan, remove } from './commands/apply'
import { deploy, logs, rollback, status } from './commands/app'
import { compareWithLive, LIVE_SCHEME, LiveManifests, saveManifest, viewManifest } from './commands/liveManifest'
import {
  copyDbCredentials,
  copyName,
  dbLogs,
  deleteContext,
  goToManifest,
  menu,
  nameOf,
  openConfigKey,
  openInConsole,
  openRoute,
  pinApp,
  revealSecret,
  runPipeline,
  signIn,
  switchContext,
} from './commands/resources'
import { Completion, Definition, Lenses, ReferenceCheck } from './editor'
import { showGitOpsGraph, showGraph } from './graphPanel'
import { Hub } from './hub'
import { Cli, cleanError, cliConfigPath, requireCli } from './lib/cli'
import { ManifestIndex } from './lib/index'
import { LiveIndex, MiabiState } from './lib/live'
import { isManifest } from './lib/manifest'
import { PlanStore } from './lib/plan'
import { registerSchemas } from './lib/schema'
import { Snippets } from './snippets'
import { StatusBar } from './statusBar'
import { ContextsTree, ManifestsTree } from './views/side'
import { WorkspaceTree } from './views/workspace'

export function activate(ctx: vscode.ExtensionContext): unknown {
  const cli = new Cli()
  const state = new MiabiState(cli)
  const live = new LiveIndex(cli, state)
  const index = new ManifestIndex()
  const hub: Hub = { cli, state, live, index, plans: new PlanStore() }
  const statusBar = new StatusBar(state)
  ctx.subscriptions.push(state, live, index, statusBar)

  let pending: NodeJS.Timeout | undefined
  const refreshSoon = (): void => {
    clearTimeout(pending)
    pending = setTimeout(() => void state.refresh(), 300)
  }
  const file = cliConfigPath()
  const watcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(path.dirname(file)), path.basename(file)),
  )
  ctx.subscriptions.push(
    watcher,
    watcher.onDidChange(refreshSoon),
    watcher.onDidCreate(refreshSoon),
    watcher.onDidDelete(refreshSoon),
    { dispose: () => clearTimeout(pending) },
  )

  const workspaceTree = new WorkspaceTree(state, live, index)
  const workspaceView = vscode.window.createTreeView('miabi.workspace', { treeDataProvider: workspaceTree, showCollapseAll: true })
  const contextsTree = new ContextsTree(state)
  const manifestsTree = new ManifestsTree(index)
  ctx.subscriptions.push(
    workspaceTree,
    workspaceView,
    contextsTree,
    manifestsTree,
    vscode.window.registerTreeDataProvider('miabi.contexts', contextsTree),
    vscode.window.registerTreeDataProvider('miabi.manifests', manifestsTree),
    state.onDidChange(() => {
      workspaceView.description = state.current?.workspace
      void vscode.commands.executeCommand('setContext', 'miabi.signedIn', !!state.current && state.reach !== 'signed-out')
    }),
  )

  const liveManifests = new LiveManifests()
  ctx.subscriptions.push(liveManifests, vscode.workspace.registerTextDocumentContentProvider(LIVE_SCHEME, liveManifests))

  const markManifest = (editor: vscode.TextEditor | undefined): void => {
    const doc = editor?.document
    void vscode.commands.executeCommand('setContext', 'miabi.isManifest', !!doc && doc.uri.scheme === 'file' && isManifest(doc))
    void vscode.commands.executeCommand('setContext', 'miabi.isLiveManifest', doc?.uri.scheme === LIVE_SCHEME)
  }
  markManifest(vscode.window.activeTextEditor)
  ctx.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(markManifest),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc === vscode.window.activeTextEditor?.document) {
        markManifest(vscode.window.activeTextEditor)
      }
    }),
  )

  const fileArg = (arg: unknown): vscode.Uri | undefined => {
    if (arg instanceof vscode.Uri) {
      return arg
    }
    const f = (arg as { file?: { uri?: vscode.Uri } } | undefined)?.file
    return f?.uri
  }
  const refresh = async (): Promise<void> => {
    cli.forget()
    await state.refresh()
    void state.checkReach()
    live.invalidate()
  }

  const commands: Record<string, (...args: never[]) => unknown> = {
    'miabi.previewPlan': (arg: unknown) => previewPlan(hub, fileArg(arg)),
    'miabi.apply': (arg: unknown) => apply(hub, fileArg(arg)),
    'miabi.delete': (arg: unknown) => remove(hub, fileArg(arg)),
    'miabi.showGraph': (arg: unknown) => showGraph(hub, ctx.extensionUri, fileArg(arg)),
    'miabi.showGitOpsGraph': (arg: unknown) => showGitOpsGraph(hub, ctx.extensionUri, arg),
    'miabi.deploy': (arg: unknown, file: unknown) => deploy(hub, nameOf(arg), fileArg(file)),
    'miabi.rollback': (arg: unknown) => rollback(hub, nameOf(arg)),
    'miabi.logs': (arg: unknown) => logs(hub, nameOf(arg)),
    'miabi.status': (arg: unknown) => status(hub, nameOf(arg)),
    'miabi.showContext': () => showContext(cli),
    'miabi.switchWorkspace': () => switchWorkspace(hub),
    'miabi.switchContext': (arg: never) => switchContext(hub, arg),
    'miabi.deleteContext': (arg: never) => deleteContext(hub, arg),
    'miabi.pinApp': () => pinApp(hub),
    'miabi.signIn': () => signIn(hub),
    'miabi.menu': () => menu(hub),
    'miabi.refresh': refresh,
    'miabi.openConsole': () => openInConsole(hub, ''),
    'miabi.openInConsole': (kind: never, data: never) => openInConsole(hub, kind, data),
    'miabi.goToManifest': (node: never) => goToManifest(hub, node),
    'miabi.viewManifest': (arg: unknown) => viewManifest(hub, liveManifests, arg),
    'miabi.compareWithLive': (arg: unknown, file: never) => compareWithLive(hub, liveManifests, arg, file),
    'miabi.saveManifest': (arg: unknown) => saveManifest(arg),
    'miabi.revealSecret': (arg: unknown) => revealSecret(hub, arg),
    'miabi.copyDbCredentials': (arg: unknown) => copyDbCredentials(hub, arg),
    'miabi.dbLogs': (arg: unknown) => dbLogs(hub, arg),
    'miabi.openConfigKey': (config: never, key: never, sensitive: never) => openConfigKey(hub, config, key, sensitive),
    'miabi.openRoute': (arg: unknown) => openRoute(arg),
    'miabi.copyName': (arg: unknown) => copyName(arg),
    'miabi.runPipeline': (arg: unknown) => runPipeline(hub, arg),
    'miabi.installCli': () => requireCli(cli),
    'miabi.showOutput': () => channel().show(true),
  }
  for (const [id, fn] of Object.entries(commands)) {
    ctx.subscriptions.push(vscode.commands.registerCommand(id, fn))
  }

  const yaml = { language: 'yaml' }
  const lenses = new Lenses(live, state, hub.plans)
  ctx.subscriptions.push(
    lenses,
    vscode.languages.registerCodeLensProvider(yaml, lenses),
    vscode.languages.registerCompletionItemProvider(yaml, new Completion(index, live, state), ':', ' ', '.'),
    vscode.languages.registerCompletionItemProvider(yaml, new Snippets(ctx.extensionPath)),
    vscode.languages.registerDefinitionProvider(yaml, new Definition(index)),
    new ReferenceCheck(index, live, state),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('miabi.cliPath')) {
        void refresh()
      }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => void refresh()),
  )

  void registerSchemas(ctx).catch((err: Error) => console.error(`miabi: schema registration failed: ${err.message}`))
  void state.refresh()
  // Trees and the status bar are not readable through the VS Code API, so integration tests get them here.
  return process.env.MIABI_VSCODE_TEST ? { hub, statusBar, workspaceTree, contextsTree, manifestsTree } : undefined
}

export function deactivate(): void {}

async function showContext(cli: Cli): Promise<void> {
  if (!(await requireCli(cli))) {
    return
  }
  const res = await cli.run(['whoami'])
  if (res.code !== 0) {
    void vscode.window.showWarningMessage(`Miabi: ${cleanError(res)}`)
    return
  }
  void vscode.window.showInformationMessage(res.stdout.trim(), { modal: true })
}

interface Workspace {
  name: string
  display_name?: string
}

async function switchWorkspace(hub: Hub): Promise<void> {
  const cli = hub.cli
  if (!(await requireCli(cli))) {
    return
  }
  let list: Workspace[]
  try {
    list = await cli.json<Workspace[]>(['workspace', 'ls'])
  } catch (err) {
    void vscode.window.showErrorMessage(`Miabi: ${(err as Error).message}`)
    return
  }
  const current = hub.state.current?.workspace
  const picked = await vscode.window.showQuickPick(
    list.map((w) => ({ label: w.name, description: [w.display_name, w.name === current ? 'current' : ''].filter(Boolean).join(' · ') })),
    { title: 'Switch workspace' },
  )
  if (!picked) {
    return
  }
  // Shells out to the terminal's own command, so there is one "current workspace", not two that drift.
  const res = await cli.run(['workspace', 'switch', picked.label])
  if (res.code !== 0) {
    void vscode.window.showErrorMessage(`Miabi: ${cleanError(res)}`)
    return
  }
  await hub.state.refresh()
}
