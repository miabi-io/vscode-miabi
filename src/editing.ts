// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode'
import { Completion, Definition, ReferenceCheck } from './editor'
import { ManifestIndex, inWorkspace } from './lib/index'
import { LIVE_SCHEME, LiveIndex, MiabiState } from './lib/live'
import { isManifest } from './lib/manifest'
import { ReadHead, registerSchemas } from './lib/schema'
import { Snippets } from './snippets'
import { ManifestsTree } from './views/side'

// Everything here works from the files alone, so the desktop and web builds share it.
export function registerEditing(
  ctx: vscode.ExtensionContext,
  deps: { index: ManifestIndex; live: LiveIndex; state: MiabiState; readHead?: ReadHead },
): ManifestsTree {
  const { index, live, state } = deps
  const yaml = { language: 'yaml' }
  const manifestsTree = new ManifestsTree(index)
  ctx.subscriptions.push(
    manifestsTree,
    vscode.window.registerTreeDataProvider('miabi.manifests', manifestsTree),
    vscode.languages.registerCompletionItemProvider(yaml, new Completion(index, live, state), ':', ' ', '.'),
    vscode.languages.registerCompletionItemProvider(yaml, new Snippets(ctx.extensionUri)),
    vscode.languages.registerDefinitionProvider(yaml, new Definition(index)),
    new ReferenceCheck(index, live, state),
  )
  const markManifest = (editor: vscode.TextEditor | undefined): void => {
    const doc = editor?.document
    void vscode.commands.executeCommand('setContext', 'miabi.isManifest', !!doc && inWorkspace(doc.uri) && isManifest(doc))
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
  void registerSchemas(ctx, deps.readHead).catch((err: Error) => console.error(`miabi: schema registration failed: ${err.message}`))
  return manifestsTree
}
