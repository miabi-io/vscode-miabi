// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode'
import { MiabiState, consoleUrl } from './live'
import { missingScope } from './run'

// A login token carries these unless it was created with fewer; admin and the registry levels need an API key.
const LOGIN_SCOPES = new Set(['read', 'write', 'deploy'])

export function showScopeError(state: MiabiState, text: string): boolean {
  const scope = missingScope(text)
  if (!scope) {
    return false
  }
  const signIn = 'Sign in again'
  const keys = 'API keys'
  const actions = LOGIN_SCOPES.has(scope) ? [signIn, keys] : [keys]
  const detail = LOGIN_SCOPES.has(scope)
    ? 'A plain sign-in grants it, or use an API key that carries it.'
    : 'Create an API key with it in the web console and sign in with that key.'
  void vscode.window
    .showErrorMessage(`Miabi: this token lacks the "${scope}" scope this action needs. ${detail}`, ...actions)
    .then((choice) => {
      if (choice === signIn) {
        void vscode.commands.executeCommand('miabi.signIn')
      } else if (choice === keys) {
        const url = consoleUrl(state, 'api-keys')
        if (url) {
          void vscode.env.openExternal(url)
        }
      }
    })
  return true
}

export function showCliError(state: MiabiState, text: string): void {
  if (!showScopeError(state, text)) {
    void vscode.window.showErrorMessage(`Miabi: ${text}`)
  }
}
