// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as path from 'path'
import * as vscode from 'vscode'
import { Hub } from '../hub'
import { requireCli } from '../lib/cli'
import { showScopeError } from '../lib/errors'
import { isManifest } from '../lib/manifest'
import { Plan, planSummary, renderPlan } from '../lib/plan'

let output: vscode.OutputChannel | undefined
export function channel(): vscode.OutputChannel {
  output ??= vscode.window.createOutputChannel('Miabi')
  return output
}

export async function currentManifest(uri?: vscode.Uri): Promise<vscode.TextDocument | undefined> {
  const doc = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document
  if (!doc || !isManifest(doc)) {
    void vscode.window.showWarningMessage('Open a miabi.io/v1 manifest first.')
    return undefined
  }
  if (doc.uri.scheme !== 'file') {
    void vscode.window.showWarningMessage('Save the manifest to a file first: the CLI reads it from disk.')
    return undefined
  }
  // The CLI reads the file from disk, so an unsaved buffer would silently apply the previous version.
  if (doc.isDirty && !(await doc.save())) {
    void vscode.window.showErrorMessage('Miabi: the manifest could not be saved, so nothing was run.')
    return undefined
  }
  return doc
}

export function startOutput(command: string): vscode.OutputChannel {
  const out = channel()
  out.clear()
  out.show(true)
  out.appendLine(`$ ${command}`)
  return out
}

export async function previewPlan(hub: Hub, uri?: vscode.Uri): Promise<void> {
  const cli = hub.cli
  const doc = await currentManifest(uri)
  if (!doc || !(await requireCli(cli))) {
    return
  }
  const file = doc.uri.fsPath
  const out = startOutput(`miabi apply -f ${path.basename(file)} --dry-run`)

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Miabi: planning…', cancellable: true },
    async (_p, token) => {
      const res = await cli.run(['apply', '-f', file, '--dry-run', '--output', 'json'], { cwd: path.dirname(file), token })
      if (token.isCancellationRequested) {
        out.appendLine('plan cancelled')
        return
      }
      if (res.code !== 0) {
        out.append(res.stderr || res.stdout)
        out.appendLine(`\nplan failed (exit ${res.code})`)
        hub.plans.clear(doc.uri)
        if (!showScopeError(hub.state, res.stderr || res.stdout)) {
          void vscode.window.showErrorMessage('Miabi: the plan failed — see the Miabi output.')
        }
        return
      }
      let plan: Plan
      try {
        plan = JSON.parse(res.stdout) as Plan
      } catch {
        out.append(res.stdout + res.stderr)
        return
      }
      plan.changes ??= []
      out.append(renderPlan(plan))
      if (res.stderr.trim()) {
        out.append(`\n${res.stderr}`)
      }
      hub.plans.set(doc, plan)
      void notify(`Miabi plan: ${planSummary(plan)}.`, out)
    },
  )
}

export async function apply(hub: Hub, uri?: vscode.Uri): Promise<void> {
  const cli = hub.cli
  const doc = await currentManifest(uri)
  if (!doc || !(await requireCli(cli))) {
    return
  }
  const file = doc.uri.fsPath
  if (vscode.workspace.getConfiguration('miabi').get<boolean>('confirmApply', true)) {
    const go = await vscode.window.showWarningMessage(
      `Apply ${path.basename(file)} to the current workspace?`,
      { modal: true, detail: 'This converges the workspace to the manifest. Preview the plan first if unsure.' },
      'Apply',
    )
    if (go !== 'Apply') {
      return
    }
  }
  const out = startOutput(`miabi apply -f ${path.basename(file)}`)

  // Not cancellable: killing the CLI would not stop the server from converging.
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Miabi: applying…' },
    async () => {
      let text = ''
      const code = await cli.stream(['apply', '-f', file], (chunk) => {
        text += chunk
        out.append(chunk)
      }, {
        cwd: path.dirname(file),
      })
      if (code === 0) {
        hub.live.invalidate()
        hub.plans.clear(doc.uri)
        void notify('Miabi: applied.', out)
      } else {
        out.appendLine(`\napply failed (exit ${code})`)
        if (!showScopeError(hub.state, text)) {
          void vscode.window.showErrorMessage('Miabi: apply failed — see the Miabi output.')
        }
      }
    },
  )
}

export async function remove(hub: Hub, uri?: vscode.Uri): Promise<void> {
  const cli = hub.cli
  const doc = await currentManifest(uri)
  if (!doc || !(await requireCli(cli))) {
    return
  }
  const file = doc.uri.fsPath
  // Always modal, whatever confirmApply says: this one destroys.
  const go = await vscode.window.showWarningMessage(
    `Delete every resource named in ${path.basename(file)}?`,
    { modal: true, detail: 'Applications, databases and volumes it names are removed from the workspace.' },
    'Delete',
  )
  if (go !== 'Delete') {
    return
  }
  const out = startOutput(`miabi delete -f ${path.basename(file)}`)

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Miabi: deleting…' },
    async () => {
      let text = ''
      const code = await cli.stream(['delete', '-f', file], (chunk) => {
        text += chunk
        out.append(chunk)
      }, {
        cwd: path.dirname(file),
      })
      if (code === 0) {
        hub.live.invalidate()
        hub.plans.clear(doc.uri)
        void notify('Miabi: deleted.', out)
      } else {
        out.appendLine(`\ndelete failed (exit ${code})`)
        if (!showScopeError(hub.state, text)) {
          void vscode.window.showErrorMessage('Miabi: delete failed — see the Miabi output.')
        }
      }
    },
  )
}

async function notify(text: string, out: vscode.OutputChannel): Promise<void> {
  const show = 'Show output'
  if ((await vscode.window.showInformationMessage(text, show)) === show) {
    out.show()
  }
}
