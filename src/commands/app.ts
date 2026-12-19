// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as path from 'path'
import * as vscode from 'vscode'
import { Hub } from '../hub'
import { Cli, cleanError, requireCli } from '../lib/cli'
import { showCliError, showScopeError } from '../lib/errors'
import { appsIn, isManifest } from '../lib/manifest'
import { Plan, renderPlan } from '../lib/plan'
import { channel, currentManifest, startOutput } from './apply'

interface App {
  name: string
  display_name?: string
  status?: string
}

interface Route {
  app_name?: string
  hosts?: string[]
  path?: string
  enabled?: boolean
  tls_mode?: string
}

// Order: the app passed in by a lens or tree item, else the open manifest's Applications, else the workspace's apps.
export async function pickApp(cli: Cli, title: string, preset?: string): Promise<string | undefined> {
  if (preset) {
    return preset
  }
  const doc = vscode.window.activeTextEditor?.document
  const inFile = doc ? appsIn(doc.getText()).map((a) => a.name) : []
  if (inFile.length === 1) {
    return inFile[0]
  }
  if (inFile.length > 1) {
    return vscode.window.showQuickPick(inFile, { title })
  }
  try {
    const apps = await cli.json<App[]>(['apps', 'ls'])
    if (apps.length === 0) {
      void vscode.window.showWarningMessage('Miabi: this workspace has no applications.')
      return undefined
    }
    const picked = await vscode.window.showQuickPick(
      apps.map((a) => ({ label: a.name, description: a.status ?? '', detail: a.display_name })),
      { title },
    )
    return picked?.label
  } catch (err) {
    void vscode.window.showErrorMessage(`Miabi: ${(err as Error).message}`)
    return undefined
  }
}

export async function appUrl(hub: Hub, app: string): Promise<vscode.Uri | undefined> {
  const res = await hub.live.list<Route>('Route', 0)
  if (!res.ok) {
    return undefined
  }
  const route = res.items.find((r) => r.app_name === app && r.enabled !== false && (r.hosts ?? []).length > 0)
  if (!route) {
    return undefined
  }
  const scheme = route.tls_mode === 'off' ? 'http' : 'https'
  return vscode.Uri.parse(`${scheme}://${route.hosts![0]}${route.path && route.path !== '/' ? route.path : ''}`)
}

export async function deploy(hub: Hub, preset?: string, uri?: vscode.Uri): Promise<void> {
  const cli = hub.cli
  if (!(await requireCli(cli))) {
    return
  }
  const app = await pickApp(cli, 'Deploy which application?', preset)
  if (!app) {
    return
  }
  const source = uri ?? (preset ? undefined : declaringManifest(app))
  if (!source) {
    return redeploy(hub, app)
  }
  const doc = await currentManifest(source)
  if (!doc) {
    return
  }
  const file = doc.uri.fsPath
  const out = startOutput(`miabi apply -f ${path.basename(file)} --dry-run`)
  const plan = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Miabi: checking ${app} against the workspace…`, cancellable: true },
    async (_p, token) => {
      const res = await cli.run(['apply', '-f', file, '--dry-run', '--output', 'json'], { cwd: path.dirname(file), token })
      if (token.isCancellationRequested) {
        return undefined
      }
      if (res.code !== 0) {
        out.append(res.stderr || res.stdout)
        if (!showScopeError(hub.state, res.stderr || res.stdout)) {
          void vscode.window.showErrorMessage(`Miabi: ${path.basename(file)} could not be planned — see the Miabi output.`)
        }
        return undefined
      }
      try {
        return JSON.parse(res.stdout) as Plan
      } catch {
        out.append(res.stdout + res.stderr)
        return undefined
      }
    },
  )
  if (!plan) {
    return
  }
  plan.changes ??= []
  const change = plan.changes.find((c) => c.kind === 'Application' && c.name === app)
  if (!change || change.action === 'noop') {
    out.appendLine(`${app} matches the manifest; redeploying it as it is.`)
    return redeploy(hub, app)
  }
  out.append(renderPlan(plan))
  hub.plans.set(doc, plan)
  // The server resolves references within the bundle, so the whole file is applied, never the app's document alone.
  const others = plan.changes.filter((c) => c !== change && c.action !== 'noop')
  if (others.length > 0) {
    const go = await vscode.window.showWarningMessage(
      `Deploying ${app} applies ${path.basename(file)}, which also changes ${others.length} other resource${others.length === 1 ? '' : 's'}.`,
      { modal: true, detail: others.map((c) => `${c.action} ${c.kind} ${c.name}`).join('\n') },
      'Apply',
    )
    if (go !== 'Apply') {
      return
    }
  }
  out.appendLine(`\n$ miabi apply -f ${path.basename(file)}`)
  // Not cancellable: killing the CLI would not stop the server from converging.
  let text = ''
  const code = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Miabi: applying ${app}…` },
    () =>
      cli.stream(
        ['apply', '-f', file],
        (c) => {
          text += c
          out.append(c)
        },
        { cwd: path.dirname(file) },
      ),
  )
  hub.live.invalidate()
  if (code !== 0) {
    return failed(hub, app, out, text)
  }
  hub.plans.clear(doc.uri)
  return succeeded(hub, app, change.action === 'create' ? 'created' : 'updated')
}

// From the palette, the open manifest declaring the app is the intent: its edits must reach the server.
function declaringManifest(app: string): vscode.Uri | undefined {
  const doc = vscode.window.activeTextEditor?.document
  if (!doc || !isManifest(doc) || !appsIn(doc.getText()).some((a) => a.name === app)) {
    return undefined
  }
  return doc.uri
}

async function redeploy(hub: Hub, app: string): Promise<void> {
  const out = channel()
  out.show(true)
  out.appendLine(`$ miabi apps deploy ${app} --wait`)
  let text = ''
  const code = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Miabi: deploying ${app}…`, cancellable: true },
    async (_p, token) => {
      const code = await hub.cli.stream(
        ['apps', 'deploy', app, '--wait'],
        (c) => {
          text += c
          out.append(c)
        },
        { token },
      )
      if (token.isCancellationRequested) {
        out.appendLine(`\nstopped waiting; the deployment of ${app} continues on the server`)
        return undefined
      }
      return code
    },
  )
  hub.live.invalidate()
  if (code === undefined) {
    return
  }
  return code === 0 ? succeeded(hub, app, 'deployed') : failed(hub, app, out, text)
}

async function failed(hub: Hub, app: string, out: vscode.OutputChannel, text: string): Promise<void> {
  if (showScopeError(hub.state, text)) {
    return
  }
  const show = 'Show output'
  const choice = await vscode.window.showErrorMessage(`Miabi: deploying ${app} failed.`, show, 'Logs')
  if (choice === show) {
    out.show()
  } else if (choice === 'Logs') {
    void logs(hub, app)
  }
}

async function succeeded(hub: Hub, app: string, verb: string): Promise<void> {
  const url = await appUrl(hub, app)
  const actions = [...(url ? ['Open app'] : []), 'Logs', 'Status']
  const choice = await vscode.window.showInformationMessage(`Miabi: ${app} ${verb}.`, ...actions)
  if (choice === 'Open app' && url) {
    void vscode.env.openExternal(url)
  } else if (choice === 'Logs') {
    void logs(hub, app)
  } else if (choice === 'Status') {
    void status(hub, app)
  }
}

export async function rollback(hub: Hub, preset?: string): Promise<void> {
  const cli = hub.cli
  if (!(await requireCli(cli))) {
    return
  }
  const app = await pickApp(cli, 'Roll back which application?', preset)
  if (!app) {
    return
  }
  const go = await vscode.window.showWarningMessage(
    `Roll ${app} back to its previous release?`,
    { modal: true },
    'Roll back',
  )
  if (go !== 'Roll back') {
    return
  }
  const res = await cli.run(['apps', 'rollback', app, '--to-previous', '--yes'])
  hub.live.invalidate()
  if (res.code === 0) {
    void vscode.window.showInformationMessage(`Miabi: ${app} rolled back.`)
  } else {
    showCliError(hub.state, cleanError(res))
  }
}

export async function status(hub: Hub, preset?: string): Promise<void> {
  if (!(await requireCli(hub.cli))) {
    return
  }
  const app = await pickApp(hub.cli, 'Status of which application?', preset)
  if (!app) {
    return
  }
  const out = channel()
  out.show(true)
  out.appendLine(`$ miabi apps status ${app}`)
  const res = await hub.cli.run(['apps', 'status', app])
  out.append(res.stdout + res.stderr)
}

// A terminal bounds scrollback, is searchable, and kills the follower when closed.
export function followInTerminal(cli: Cli, name: string, args: string[]): void {
  vscode.window.terminals.find((t) => t.name === name)?.dispose()
  vscode.window
    .createTerminal({
      name,
      shellPath: cli.binary,
      shellArgs: args,
      iconPath: new vscode.ThemeIcon('output'),
      isTransient: true,
    })
    .show()
}

export async function logs(hub: Hub, preset?: string): Promise<void> {
  if (!(await requireCli(hub.cli))) {
    return
  }
  const app = await pickApp(hub.cli, 'Tail which application?', preset)
  if (app) {
    followInTerminal(hub.cli, `Miabi logs: ${app}`, ['apps', 'logs', app, '--follow'])
  }
}
