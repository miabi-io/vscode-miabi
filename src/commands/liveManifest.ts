// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as path from 'path'
import * as vscode from 'vscode'
import { Hub } from '../hub'
import { cleanError, requireCli } from '../lib/cli'
import { LIVE_SCHEME } from '../lib/live'
import { documentsMatching } from '../lib/manifest'
import { pickApp } from './app'
import { nameOf } from './resources'

export class LiveManifests implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly docs = new Map<string, string>()
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>()
  readonly onDidChange = this.emitter.event

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.docs.get(uri.toString()) ?? ''
  }

  set(uri: vscode.Uri, text: string): void {
    this.docs.set(uri.toString(), text)
    this.emitter.fire(uri)
  }

  dispose(): void {
    this.emitter.dispose()
  }
}

function liveUri(ws: string, app: string, suffix = 'live'): vscode.Uri {
  return vscode.Uri.from({ scheme: LIVE_SCHEME, path: `/${ws}/${app}.${suffix}.yaml` })
}

// Every export writes an audit entry on the server, so this only runs on an explicit action.
async function exportApp(hub: Hub, app: string): Promise<{ ws: string; text: string } | undefined> {
  if (!(await requireCli(hub.cli))) {
    return undefined
  }
  const ws = hub.state.current?.workspace
  if (!ws) {
    void vscode.window.showWarningMessage('Miabi: select a workspace first.')
    return undefined
  }
  const res = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: `Miabi: exporting ${app}` },
    () => hub.cli.run(['apps', 'manifest', app, '--workspace', ws]),
  )
  if (res.code !== 0) {
    const msg = cleanError(res)
    void vscode.window.showErrorMessage(
      /unknown command/i.test(msg) ? 'Miabi: update the miabi CLI to export manifests (`miabi apps manifest`).' : `Miabi: ${msg}`,
    )
    return undefined
  }
  return { ws, text: res.stdout }
}

export async function viewManifest(hub: Hub, live: LiveManifests, arg: unknown): Promise<void> {
  const app = await pickApp(hub.cli, 'View the live manifest of', nameOf(arg))
  if (!app) {
    return
  }
  const got = await exportApp(hub, app)
  if (!got) {
    return
  }
  const uri = liveUri(got.ws, app)
  live.set(uri, got.text)
  const doc = await vscode.workspace.openTextDocument(uri)
  await vscode.languages.setTextDocumentLanguage(doc, 'yaml')
  await vscode.window.showTextDocument(doc, { preview: false })
}

export async function saveManifest(arg: unknown): Promise<void> {
  const doc = arg instanceof vscode.Uri ? await vscode.workspace.openTextDocument(arg) : vscode.window.activeTextEditor?.document
  if (!doc || doc.uri.scheme !== LIVE_SCHEME) {
    return
  }
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri
  const name = path.posix.basename(doc.uri.path).replace(/\.live\.yaml$/, '.yaml')
  const target = await vscode.window.showSaveDialog({
    defaultUri: folder ? vscode.Uri.joinPath(folder, name) : undefined,
    filters: { YAML: ['yaml', 'yml'] },
    title: 'Save the live manifest to the workspace',
  })
  if (!target) {
    return
  }
  await vscode.workspace.fs.writeFile(target, Buffer.from(doc.getText(), 'utf8'))
  await vscode.window.showTextDocument(target)
}

export async function compareWithLive(hub: Hub, live: LiveManifests, arg: unknown, file?: vscode.Uri): Promise<void> {
  const app = nameOf(arg)
  if (!app) {
    return
  }
  const found = file ? [new vscode.Location(file, new vscode.Position(0, 0))] : await hub.index.find('Application', app)
  if (!found.length) {
    void vscode.window.showInformationMessage(`No manifest in this folder declares Application ${app}.`)
    return
  }
  const pick =
    found.length === 1
      ? found[0]
      : (
          await vscode.window.showQuickPick(
            found.map((l) => ({ label: vscode.workspace.asRelativePath(l.uri), l })),
            { title: `Application ${app} is declared in several files` },
          )
        )?.l
  if (!pick) {
    return
  }
  const got = await exportApp(hub, app)
  if (!got) {
    return
  }
  const liveSide = liveUri(got.ws, app)
  live.set(liveSide, got.text)
  const local = (await vscode.workspace.openTextDocument(pick.uri)).getText()
  const match = documentsMatching(local, got.text)
  let localSide = pick.uri
  // A file that declares more than the export would drown the drift in unrelated documents, so diff only the shared ones.
  if (!match.whole) {
    localSide = liveUri(got.ws, app, 'local')
    live.set(localSide, match.text)
  }
  await vscode.commands.executeCommand(
    'vscode.diff',
    liveSide,
    localSide,
    `${app}: live in ${got.ws} ↔ ${vscode.workspace.asRelativePath(pick.uri)}${match.whole ? '' : ' (shared resources only)'}`,
  )
}
