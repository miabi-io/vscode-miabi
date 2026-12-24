// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as path from 'path'
import * as vscode from 'vscode'
import { Hub } from '../hub'
import { cleanError, requireCli } from '../lib/cli'
import { showCliError, showScopeError } from '../lib/errors'
import { ContextView, consoleUrl } from '../lib/live'
import { Node, PIN_KINDS } from '../views/workspace'
import { channel } from './apply'
import { followInTerminal } from './app'

const CONSOLE_PATHS: Record<string, (d: { id?: number }) => string> = {
  app: (d) => `apps/${d.id}`,
  db: (d) => `databases/${d.id}`,
  volume: (d) => `volumes/${d.id}`,
  route: (d) => `routes/${d.id}`,
  domain: (d) => `domains/${d.id}`,
  certificate: (d) => `certificates/${d.id}`,
  stack: (d) => `stacks/${d.id}`,
  pipeline: (d) => `pipelines/${d.id}/runs`,
  gitops: (d) => `gitops/${d.id}`,
  job: () => 'jobs',
  cronjob: () => 'jobs',
  config: () => 'configs',
  secret: () => 'secrets',
  repo: () => 'registry',
}

export function nameOf(arg: unknown): string | undefined {
  if (typeof arg === 'string') {
    return arg
  }
  if (arg instanceof Node) {
    return arg.data?.name
  }
  return undefined
}

export async function openInConsole(hub: Hub, kindOrNode?: string | Node, data?: { id?: number }): Promise<void> {
  let target = ''
  if (kindOrNode instanceof Node) {
    target = kindOrNode.kind && kindOrNode.data ? (CONSOLE_PATHS[kindOrNode.kind]?.(kindOrNode.data) ?? '') : ''
  } else if (kindOrNode) {
    target = data && CONSOLE_PATHS[kindOrNode] ? CONSOLE_PATHS[kindOrNode](data) : kindOrNode
  }
  const url = consoleUrl(hub.state, target)
  if (!url) {
    void vscode.window.showWarningMessage('Miabi: no current context to open.')
    return
  }
  await vscode.env.openExternal(url)
}

export async function goToManifest(hub: Hub, node: Node): Promise<void> {
  const kinds: Record<string, string> = {
    app: 'Application',
    db: 'DatabaseInstance',
    volume: 'Volume',
    route: 'Route',
    domain: 'Domain',
    certificate: 'Certificate',
    job: 'Job',
    cronjob: 'CronJob',
    config: 'Config',
    secret: 'Secret',
    stack: 'Stack',
    pipeline: 'Pipeline',
    gitops: 'GitSource',
  }
  const kind = node.kind ? kinds[node.kind] : undefined
  if (!kind || !node.data?.name) {
    return
  }
  const found = await hub.index.find(kind, node.data.name)
  if (!found.length) {
    void vscode.window.showInformationMessage(`No manifest in this folder declares ${kind} ${node.data.name}.`)
    return
  }
  const pick =
    found.length === 1
      ? found[0]
      : (
          await vscode.window.showQuickPick(
            found.map((l) => ({ label: vscode.workspace.asRelativePath(l.uri), description: `line ${l.range.start.line + 1}`, l })),
            { title: `${kind} ${node.data.name} is declared in several files` },
          )
        )?.l
  if (pick) {
    await vscode.window.showTextDocument(pick.uri, { selection: pick.range })
  }
}

// Copied to the clipboard rather than shown, then cleared after a minute if nothing else was copied meanwhile.
async function copySensitive(label: string, value: string): Promise<void> {
  await vscode.env.clipboard.writeText(value)
  void vscode.window.showInformationMessage(`Miabi: ${label} copied to the clipboard; it is cleared in 60 seconds.`)
  setTimeout(async () => {
    if ((await vscode.env.clipboard.readText()) === value) {
      await vscode.env.clipboard.writeText('')
    }
  }, 60_000)
}

export async function revealSecret(hub: Hub, arg: unknown): Promise<void> {
  const name = nameOf(arg)
  if (!name || !(await requireCli(hub.cli))) {
    return
  }
  const go = await vscode.window.showWarningMessage(
    `Reveal secret ${name}?`,
    { modal: true, detail: 'The decrypted value is copied to the clipboard. Revealing is admin-only and audited.' },
    'Reveal and copy',
  )
  if (go !== 'Reveal and copy') {
    return
  }
  const res = await hub.cli.run(['secrets', 'reveal', name])
  if (res.code !== 0) {
    showCliError(hub.state, cleanError(res))
    return
  }
  await copySensitive(`secret ${name}`, res.stdout.replace(/\r?\n$/, ''))
}

export async function copyDbCredentials(hub: Hub, arg: unknown): Promise<void> {
  const name = nameOf(arg)
  if (!name || !(await requireCli(hub.cli))) {
    return
  }
  const go = await vscode.window.showWarningMessage(
    `Copy the admin connection URI of ${name}?`,
    { modal: true, detail: 'It carries the admin password. Revealing credentials is admin-only.' },
    'Copy',
  )
  if (go !== 'Copy') {
    return
  }
  try {
    const info = await hub.cli.json<{ uri?: string }>(['db', 'credentials', name])
    if (!info.uri) {
      throw new Error('the server returned no connection URI')
    }
    await copySensitive(`connection URI of ${name}`, info.uri)
  } catch (err) {
    showCliError(hub.state, (err as Error).message)
  }
}

export async function dbLogs(hub: Hub, arg: unknown): Promise<void> {
  const name = nameOf(arg)
  if (name && (await requireCli(hub.cli))) {
    followInTerminal(hub.cli, `Miabi db logs: ${name}`, ['db', 'logs', name, '--follow'])
  }
}

const LANGUAGES: Record<string, string> = {
  '.json': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.conf': 'properties',
  '.ini': 'ini',
  '.toml': 'toml',
  '.env': 'dotenv',
  '.xml': 'xml',
  '.sh': 'shellscript',
  '.js': 'javascript',
  '.md': 'markdown',
  '.html': 'html',
  '.css': 'css',
  '.sql': 'sql',
}

export async function openConfigKey(hub: Hub, config: string, key: string, sensitive: boolean): Promise<void> {
  if (!(await requireCli(hub.cli))) {
    return
  }
  const args = ['configs', 'cat', config, key]
  if (sensitive) {
    const go = await vscode.window.showWarningMessage(
      `Open ${config}/${key}?`,
      { modal: true, detail: 'This config is marked sensitive. Reading it is admin-only and audited.' },
      'Open',
    )
    if (go !== 'Open') {
      return
    }
    args.push('--reveal')
  }
  const res = await hub.cli.run(args)
  if (res.code !== 0) {
    showCliError(hub.state, cleanError(res))
    return
  }
  const language = LANGUAGES[path.extname(key).toLowerCase()] ?? 'plaintext'
  const doc = await vscode.workspace.openTextDocument({ content: res.stdout, language })
  await vscode.window.showTextDocument(doc, { preview: true })
}

export async function openRoute(arg: unknown): Promise<void> {
  const data = arg instanceof Node ? arg.data : undefined
  const host = data?.hosts?.[0]
  if (!host) {
    return
  }
  const scheme = data.tls_mode === 'off' ? 'http' : 'https'
  await vscode.env.openExternal(
    vscode.Uri.parse(`${scheme}://${host}${data.path && data.path !== '/' ? data.path : ''}`),
  )
}

export async function copyName(arg: unknown): Promise<void> {
  const name = nameOf(arg)
  if (name) {
    await vscode.env.clipboard.writeText(name)
  }
}

export async function runPipeline(hub: Hub, arg: unknown): Promise<void> {
  if (!(await requireCli(hub.cli))) {
    return
  }
  let name = nameOf(arg)
  if (!name) {
    const res = await hub.live.list<{ name: string }>('Pipeline', 0)
    if (!res.ok) {
      showCliError(hub.state, res.message)
      return
    }
    name = (await vscode.window.showQuickPick(res.items.map((p) => p.name), { title: 'Run which pipeline?' })) ?? ''
  }
  if (!name) {
    return
  }
  const out = channel()
  out.show(true)
  out.appendLine(`$ miabi pipeline run ${name}`)
  let text = ''
  const code = await hub.cli.stream(['pipeline', 'run', name], (c) => {
    text += c
    out.append(c)
  })
  if (code === 0) {
    const runs = 'Runs'
    const choice = await vscode.window.showInformationMessage(`Miabi: pipeline ${name} started.`, runs)
    if (choice === runs) {
      const res = await hub.live.list<{ id: number; name: string }>('Pipeline')
      const hit = res.ok ? res.items.find((p) => p.name === name) : undefined
      void openInConsole(hub, hit ? 'pipeline' : 'pipelines', hit)
    }
  } else if (!showScopeError(hub.state, text)) {
    void vscode.window.showErrorMessage(`Miabi: starting pipeline ${name} failed — see the Miabi output.`)
  }
}

export async function switchContext(hub: Hub, arg?: ContextView): Promise<void> {
  if (!(await requireCli(hub.cli))) {
    return
  }
  let name = arg?.name
  if (!name) {
    const picked = await vscode.window.showQuickPick(
      hub.state.contexts.map((c) => ({
        label: c.name,
        description: [c.workspace, c.current ? 'current' : ''].filter(Boolean).join(' · '),
        detail: c.server,
      })),
      { title: 'Switch context' },
    )
    name = picked?.label
  }
  if (!name) {
    return
  }
  const res = await hub.cli.run(['context', 'use', name])
  if (res.code !== 0) {
    showCliError(hub.state, cleanError(res))
  }
  await hub.state.refresh()
}

export async function deleteContext(hub: Hub, arg?: ContextView): Promise<void> {
  if (!arg?.name) {
    return
  }
  const go = await vscode.window.showWarningMessage(
    `Delete context ${arg.name}?`,
    { modal: true, detail: `Its stored token for ${arg.server} is removed from the CLI config.` },
    'Delete',
  )
  if (go !== 'Delete') {
    return
  }
  const res = await hub.cli.run(['context', 'delete', arg.name])
  if (res.code !== 0) {
    showCliError(hub.state, cleanError(res))
  }
  await hub.state.refresh()
}

export async function setPin(hub: Hub, node: Node | undefined, pin: boolean): Promise<void> {
  const kind = node?.kind ? PIN_KINDS[node.kind] : undefined
  const name = node?.data?.name as string | undefined
  if (!kind || !name || !(await requireCli(hub.cli))) {
    return
  }
  const res = await hub.cli.run([pin ? 'pin' : 'unpin', kind === 'application' ? 'app' : kind, name])
  if (res.code !== 0) {
    const text = cleanError(res)
    showCliError(hub.state, /unknown command/i.test(text) ? 'update the miabi CLI to pin resources.' : text)
    return
  }
  hub.live.invalidate()
}

export async function pinApp(hub: Hub): Promise<void> {
  if (!(await requireCli(hub.cli))) {
    return
  }
  const res = await hub.live.list<{ name: string; status?: string }>('Application', 0)
  if (!res.ok) {
    showCliError(hub.state, res.message)
    return
  }
  const unpin = '$(close) Clear the default app'
  const current = hub.state.current?.app
  const items = [
    ...(current ? [{ label: unpin, description: `currently ${current}` }] : []),
    ...res.items.map((a) => ({ label: a.name, description: a.name === current ? 'default' : a.status })),
  ]
  const picked = await vscode.window.showQuickPick(items, {
    title: 'Set the default app',
    placeHolder: 'Commands that take an app use this one by default, here and in the terminal',
  })
  if (!picked) {
    return
  }
  const out = await hub.cli.run(picked.label === unpin ? ['use', '--clear'] : ['use', picked.label])
  if (out.code !== 0) {
    showCliError(hub.state, cleanError(out))
  }
  await hub.state.refresh()
}

export async function signIn(hub: Hub): Promise<void> {
  if (!(await requireCli(hub.cli))) {
    return
  }
  const cur = hub.state.current
  const other = 'Another server…'
  const options = [...(cur ? [`Sign in again to ${cur.server}`] : []), other]
  const choice = options.length === 1 ? other : await vscode.window.showQuickPick(options, { title: 'Sign in to Miabi' })
  if (!choice) {
    return
  }
  const args = ['login']
  if (choice === other) {
    const server = await vscode.window.showInputBox({
      title: 'Miabi server URL',
      placeHolder: 'https://miabi.example.com',
      validateInput: (v) => (/^https?:\/\/\S+$/.test(v.trim()) ? undefined : 'Enter an http(s) URL'),
    })
    if (!server) {
      return
    }
    args.push('--server', server.trim())
  } else if (cur) {
    args.push('--context', cur.name)
  }
  const term = vscode.window.createTerminal({
    name: 'Miabi sign-in',
    shellPath: hub.cli.binary,
    shellArgs: args,
    iconPath: new vscode.ThemeIcon('sign-in'),
  })
  term.show()
  const done = vscode.window.onDidCloseTerminal((t) => {
    if (t === term) {
      done.dispose()
      void hub.state.refresh()
    }
  })
}

export async function menu(hub: Hub): Promise<void> {
  const s = hub.state
  type Entry = vscode.QuickPickItem & { run?: () => unknown }
  const entries: Entry[] = []
  if (!s.current || s.reach === 'signed-out') {
    entries.push({ label: '$(sign-in) Sign in…', run: () => signIn(hub) })
  }
  if (s.current) {
    entries.push(
      { label: '$(arrow-swap) Switch workspace…', description: s.current.workspace, run: () => vscode.commands.executeCommand('miabi.switchWorkspace') },
      { label: '$(server) Switch context…', description: s.current.name, run: () => switchContext(hub) },
      { label: '$(target) Set the default app…', description: s.current.app, run: () => pinApp(hub) },
      { label: '$(link-external) Open console', run: () => openInConsole(hub, '') },
      { label: '$(list-tree) Show workspace', run: () => vscode.commands.executeCommand('miabi.workspace.focus') },
    )
  } else {
    entries.push({ label: '$(server) Switch context…', run: () => switchContext(hub) })
  }
  entries.push(
    { label: '$(refresh) Refresh', run: () => vscode.commands.executeCommand('miabi.refresh') },
    { label: '$(output) Show output', run: () => channel().show() },
  )
  const picked = await vscode.window.showQuickPick(entries, { title: 'Miabi' })
  await picked?.run?.()
}
