// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode'
import { registerEditing } from './editing'
import { showGraph } from './graphPanel'
import { ManifestIndex } from './lib/index'
import { LiveIndex, MiabiState } from './lib/live'
import { NO_CLI } from './lib/run'

const DESKTOP_ONLY =
  'This needs the miabi CLI, so it works in desktop VS Code or a remote workspace (Codespaces, SSH, containers), not in a browser-only one.'

export function activate(ctx: vscode.ExtensionContext): void {
  void vscode.commands.executeCommand('setContext', 'miabi.web', true)
  const index = new ManifestIndex()
  const state = new MiabiState(NO_CLI)
  const live = new LiveIndex(NO_CLI, state)
  ctx.subscriptions.push(index, state, live)
  registerEditing(ctx, { index, live, state })
  const hub = { cli: NO_CLI, index, live, state, web: true }
  ctx.subscriptions.push(
    vscode.commands.registerCommand('miabi.showGraph', (arg: unknown) =>
      showGraph(hub, ctx.extensionUri, arg instanceof vscode.Uri ? arg : undefined),
    ),
  )

  // Menus hide these here, but a keybinding or another extension can still call one.
  const contributed = (ctx.extension.packageJSON as { contributes?: { commands?: { command: string }[] } }).contributes?.commands ?? []
  for (const { command } of contributed.filter((c) => c.command !== 'miabi.showGraph')) {
    ctx.subscriptions.push(
      vscode.commands.registerCommand(command, async () => {
        const more = 'Learn more'
        if ((await vscode.window.showInformationMessage(DESKTOP_ONLY, more)) === more) {
          void vscode.env.openExternal(vscode.Uri.parse('https://docs.miabi.io/docs/cicd/cli#install'))
        }
      }),
    )
  }
}

export function deactivate(): void {}
