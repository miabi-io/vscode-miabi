// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode'
import { atLineStart, parseSnippets, previewOf, Snippet } from './lib/snippets'

// A contributed snippet is labelled with its prefix; a provider can label it with its name instead.
export class Snippets implements vscode.CompletionItemProvider {
  private snippets: Promise<Snippet[]> | undefined

  constructor(private readonly extensionUri: vscode.Uri) {}

  async provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.CompletionItem[]> {
    const range = doc.getWordRangeAtPosition(pos, /[\w-]+/) ?? new vscode.Range(pos, pos)
    if (!atLineStart(doc.lineAt(pos.line).text.slice(0, range.start.character))) {
      return []
    }
    this.snippets ??= Promise.resolve(vscode.workspace.fs.readFile(vscode.Uri.joinPath(this.extensionUri, 'snippets', 'miabi.json'))).then(
      (b) => parseSnippets(new TextDecoder().decode(b)),
    )
    return (await this.snippets).map((s, i) => {
      const item = new vscode.CompletionItem(s.label, vscode.CompletionItemKind.Snippet)
      item.insertText = new vscode.SnippetString(s.body)
      item.filterText = [s.label, ...s.prefixes].join(' ')
      item.sortText = `~miabi-${String(i).padStart(3, '0')}`
      item.range = range
      item.documentation = new vscode.MarkdownString(`${s.description}\n\n`).appendCodeblock(previewOf(s.body), 'yaml')
      return item
    })
  }
}
