// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode'
import { MiabiState } from './lib/live'
import { globToRegExp } from './lib/manifest'

const MARK = '$(miabi-mark)'

const LINK_COMMANDS = [
  'miabi.switchWorkspace',
  'miabi.switchContext',
  'miabi.pinApp',
  'miabi.openConsole',
  'miabi.signIn',
  'miabi.refresh',
]

export function isHighlighted(state: MiabiState): boolean {
  const cur = state.current
  if (!cur) {
    return false
  }
  const globs = vscode.workspace.getConfiguration('miabi').get<string[]>('highlightContexts') ?? []
  let host = ''
  try {
    host = new URL(cur.server).host
  } catch {
    host = cur.server
  }
  const subjects = [cur.name, cur.workspace ?? '', host].filter(Boolean)
  return globs.some((g) => {
    const re = globToRegExp(g)
    return subjects.some((s) => re.test(s))
  })
}

export class StatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('miabi.context', vscode.StatusBarAlignment.Left, 100)
  private readonly subs: vscode.Disposable[]

  constructor(private readonly state: MiabiState) {
    this.item.name = 'Miabi context'
    this.item.command = 'miabi.menu'
    this.subs = [
      state.onDidChange(() => this.render()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('miabi.highlightContexts') || e.affectsConfiguration('miabi.statusBar.showContext')) {
          this.render()
        }
      }),
    ]
  }

  render(): void {
    const s = this.state
    if (!s.cliVersion) {
      this.item.hide()
      return
    }
    const cur = s.current
    if (!cur) {
      this.item.text = `${MARK} Miabi: signed out`
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
      this.item.tooltip = this.tooltip()
      this.item.show()
      return
    }
    const showContext = vscode.workspace.getConfiguration('miabi').get<boolean>('statusBar.showContext', false)
    const icon = s.reach === 'ok' || s.reach === 'unknown' ? MARK : '$(warning)'
    const place = `${cur.workspace || 'no workspace'}${cur.app ? ' / ' + cur.app : ''}`
    this.item.text = showContext ? `${icon} ${place} (${cur.name})` : `${icon} ${place}`
    this.item.backgroundColor = isHighlighted(s)
      ? new vscode.ThemeColor('statusBarItem.errorBackground')
      : s.reach === 'signed-out' || s.reach === 'unreachable'
        ? new vscode.ThemeColor('statusBarItem.warningBackground')
        : undefined
    this.item.tooltip = this.tooltip()
    this.item.show()
  }

  private tooltip(): vscode.MarkdownString {
    const s = this.state
    const cur = s.current
    const md = new vscode.MarkdownString('', true)
    md.isTrusted = { enabledCommands: LINK_COMMANDS }
    md.supportThemeIcons = true
    md.appendMarkdown(`${MARK} **Miabi**`)
    if (isHighlighted(s)) {
      md.appendMarkdown(' — $(alert) highlighted context')
    }
    md.appendMarkdown('\n\n')
    const row = (label: string, value: string | undefined): void => {
      if (value) {
        md.appendMarkdown(`${label}: `)
        md.appendText(value)
        md.appendMarkdown('  \n')
      }
    }
    if (cur) {
      row('Context', cur.name)
      row('Server', cur.server)
      row('User', cur.user)
      row('Workspace', cur.workspace ?? '(none selected)')
      row('Default app', cur.app)
    }
    row('CLI', s.cliVersion)
    const state = {
      ok: 'connected',
      unknown: 'checking…',
      'signed-out': 'signed out',
      unreachable: 'server unreachable',
    }[s.reach]
    row('State', state + (s.reachDetail && s.reach !== 'ok' ? ` — ${s.reachDetail}` : ''))
    md.appendMarkdown('\n---\n\n')
    const links = cur
      ? [
          '[$(arrow-swap) Workspace](command:miabi.switchWorkspace)',
          '[$(server) Context](command:miabi.switchContext)',
          '[$(target) Default app](command:miabi.pinApp)',
          '[$(link-external) Console](command:miabi.openConsole)',
          '[$(refresh) Refresh](command:miabi.refresh)',
        ]
      : ['[$(sign-in) Sign in](command:miabi.signIn)', '[$(server) Context](command:miabi.switchContext)']
    if (cur && s.reach === 'signed-out') {
      links.unshift('[$(sign-in) Sign in](command:miabi.signIn)')
    }
    md.appendMarkdown(links.join(' · '))
    return md
  }

  dispose(): void {
    this.subs.forEach((d) => d.dispose())
    this.item.dispose()
  }
}
