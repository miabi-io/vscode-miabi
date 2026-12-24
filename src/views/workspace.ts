// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode'
import { ManifestIndex } from '../lib/index'
import { LiveIndex, LiveResult, MiabiState } from '../lib/live'
import { certificateExpiry } from '../lib/certificate'
import { missingScope } from '../lib/run'

type Item = any

export class Node {
  constructor(
    readonly item: vscode.TreeItem,
    readonly children?: () => Promise<Node[]>,
    readonly kind?: string,
    readonly data?: Item,
  ) {}
}

interface Group {
  kind: string
  label: string
  icon: string
  args: string[]
  manifestKind?: string
  build: (item: Item, ctx: Build) => Node
  extra?: (ctx: Build) => Node[]
}

interface Build {
  view: WorkspaceTree
  declared: Set<string>
  pinned: Set<string>
}

export interface Pin {
  kind: string
  name: string
}

// Server pin kinds, keyed by the tree's group kind; only these can be pinned.
export const PIN_KINDS: Record<string, string> = { app: 'application', db: 'database', volume: 'volume', stack: 'stack' }

export function age(iso: string | undefined): string {
  if (!iso) {
    return ''
  }
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return `${Math.floor(s)}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

export function bytes(n: number | undefined): string {
  if (!n) {
    return '0 B'
  }
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

// Live state comes from `apps ls` on servers that support it; older ones only send the stored status.
function appDescription(a: Item): string {
  const live = a.live
  if (!live) {
    return a.status
  }
  const parts = [live.status]
  if (live.desired > 1 || live.ready < live.desired) {
    parts.push(`${live.ready}/${live.desired}`)
  }
  if (live.restart_count > 0) {
    parts.push(plural(live.restart_count, 'restart'))
  }
  return parts.join(' · ')
}

function statusIcon(status: string | undefined): vscode.ThemeIcon {
  const s = (status ?? '').toLowerCase()
  if (/^(running|live|succeeded|success|active|healthy|ready|verified|completed)$/.test(s)) {
    return new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('testing.iconPassed'))
  }
  if (/fail|error|crash|unhealthy|exited|dead|no_container|restarting/.test(s)) {
    return new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'))
  }
  if (/pending|deploying|building|starting|queued|issuing|running_|progress|syncing/.test(s)) {
    return new vscode.ThemeIcon('sync~spin')
  }
  if (/stopped|paused|disabled|cancel|suspend/.test(s)) {
    return new vscode.ThemeIcon('circle-slash')
  }
  return new vscode.ThemeIcon('circle-outline')
}

function gitopsIcon(status: string | undefined): vscode.ThemeIcon {
  switch (status) {
    case 'synced':
      return new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('testing.iconPassed'))
    case 'out_of_sync':
    case 'degraded':
      return new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'))
    case 'error':
      return new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'))
    case 'progressing':
      return new vscode.ThemeIcon('sync~spin')
  }
  return new vscode.ThemeIcon('circle-outline')
}

function leaf(label: string, opts: Partial<vscode.TreeItem> = {}): Node {
  const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None)
  Object.assign(item, opts)
  return new Node(item)
}

function message(label: string, icon: string, command?: vscode.Command, tooltip?: string): Node {
  return leaf(label, { iconPath: new vscode.ThemeIcon(icon), command, tooltip, contextValue: 'miabi.message' })
}

function resource(
  kind: string,
  data: Item,
  label: string,
  opts: Partial<vscode.TreeItem>,
  ctx: Build,
  children?: () => Promise<Node[]>,
): Node {
  const declared = ctx.declared.has(data.name)
  const pinned = ctx.pinned.has(data.name)
  const item = new vscode.TreeItem(
    label,
    children ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
  )
  Object.assign(item, opts)
  if (declared || pinned) {
    item.description = [opts.description, declared ? 'manifest' : '', pinned ? 'pinned' : ''].filter(Boolean).join(' · ')
  }
  item.contextValue = `miabi.${kind}${declared ? '.declared' : ''}${pinned ? '.pinned' : kind in PIN_KINDS ? '.pinnable' : ''}`
  return new Node(item, children, kind, data)
}

function folder(label: string, icon: string, children: () => Promise<Node[]>): Node {
  const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Collapsed)
  item.iconPath = new vscode.ThemeIcon(icon)
  item.contextValue = 'miabi.folder'
  return new Node(item, children)
}

const GROUPS: Group[] = [
  {
    kind: 'app',
    label: 'Applications',
    icon: 'rocket',
    args: ['apps', 'ls'],
    manifestKind: 'Application',
    build: (a, ctx) =>
      resource(
        'app',
        a,
        a.name,
        {
          description: appDescription(a),
          iconPath: statusIcon(a.live?.status ?? a.status),
          tooltip: new vscode.MarkdownString(
            `**${a.display_name || a.name}**\n\n${a.source_type === 'git' ? `git: ${a.git_repo ?? ''}` : `image: \`${a.image ?? ''}${a.tag ? ':' + a.tag : ''}\``}` +
              (a.live ? `  \nready ${a.live.ready}/${a.live.desired} · ${plural(a.live.restart_count ?? 0, 'restart')}` : ''),
          ),
        },
        ctx,
        async () => [
          folder('Deployments', 'history', () => ctx.view.deployments(a.name)),
          folder('Releases', 'tag', () => ctx.view.releases(a.name)),
          folder('Environment', 'symbol-variable', () => ctx.view.env(a.name)),
          folder('Routes', 'globe', () => ctx.view.routesOf(a.name)),
        ],
      ),
  },
  {
    kind: 'db',
    label: 'Databases',
    icon: 'database',
    args: ['db', 'ls'],
    manifestKind: 'DatabaseInstance',
    build: (d, ctx) =>
      resource(
        'db',
        d,
        d.name,
        {
          description: [`${d.engine} ${d.version ?? ''}`.trim(), d.status].filter(Boolean).join(' · '),
          iconPath: statusIcon(d.status),
          tooltip: `${d.engine} ${d.version ?? ''}${d.server_name ? ` on ${d.server_name}` : ''}`,
        },
        ctx,
        () => ctx.view.logicalDatabases(d.name),
      ),
  },
  {
    kind: 'volume',
    label: 'Volumes',
    icon: 'server',
    args: ['volumes', 'ls'],
    manifestKind: 'Volume',
    build: (v, ctx) =>
      resource(
        'volume',
        v,
        v.name,
        {
          description: `${bytes(v.used_bytes)} used${v.size_bytes ? ` of ${bytes(v.size_bytes)}` : ''}`,
          iconPath: new vscode.ThemeIcon('server'),
          tooltip: [v.driver, v.server_name, v.access_mode].filter(Boolean).join(' · '),
        },
        ctx,
        async () => [
          folder('Backups', 'archive', () => ctx.view.volumeBackups(v.name)),
        ],
      ),
  },
  {
    kind: 'route',
    label: 'Routes',
    icon: 'globe',
    args: ['routes', 'ls'],
    manifestKind: 'Route',
    build: (r, ctx) => routeNode(r, ctx),
  },
  {
    kind: 'domain',
    label: 'Domains',
    icon: 'symbol-namespace',
    args: ['domains', 'ls'],
    manifestKind: 'Domain',
    build: (d, ctx) =>
      resource(
        'domain',
        d,
        d.name,
        {
          description: [d.banned ? 'banned' : d.verified ? 'verified' : 'unverified', d.certificate_name ? `certificate ${d.certificate_name}` : d.tls_mode, d.wildcard ? 'subdomains reserved' : '']
            .filter(Boolean)
            .join(' · '),
          iconPath: d.banned ? statusIcon('failed') : d.verified ? statusIcon('verified') : new vscode.ThemeIcon('warning'),
          tooltip: d.verified
            ? 'Verified'
            : d.challenge_host
              ? `Add a TXT record ${d.challenge_host} = ${d.challenge_value}`
              : d.verification_error || 'Not verified',
        },
        ctx,
      ),
  },
  {
    kind: 'certificate',
    label: 'Certificates',
    icon: 'verified',
    args: ['certificates', 'ls'],
    manifestKind: 'Certificate',
    build: (c, ctx) => {
      const names: string[] = c.dns_names?.length ? c.dns_names : (c.requested_names ?? [])
      const expiry = certificateExpiry(c.not_after)
      return resource(
        'certificate',
        c,
        c.name,
        {
          description: [c.source, c.status === 'active' ? '' : c.status, expiry.text].filter(Boolean).join(' · '),
          iconPath: c.status === 'active' && expiry.soon ? new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground')) : statusIcon(c.status),
          tooltip: [names.join(', '), c.issuer && `Issued by ${c.issuer}`, c.last_error, c.source === 'acme' && !c.auto_renew ? 'Does not renew by itself' : '']
            .filter(Boolean)
            .join('\n'),
        },
        ctx,
      )
    },
  },
  {
    kind: 'job',
    label: 'Jobs',
    icon: 'run',
    args: ['jobs', 'ls'],
    manifestKind: 'Job',
    build: (j, ctx) =>
      resource(
        'job',
        j,
        j.name,
        { description: `${j.app_name ?? ''} · ${(j.command ?? []).join(' ')}`, iconPath: new vscode.ThemeIcon('run') },
        ctx,
      ),
    extra: (ctx) => [folder('Recent runs', 'history', () => ctx.view.jobRuns())],
  },
  {
    kind: 'cronjob',
    label: 'CronJobs',
    icon: 'watch',
    args: ['cronjobs', 'ls'],
    manifestKind: 'CronJob',
    build: (c, ctx) =>
      resource(
        'cronjob',
        c,
        c.name,
        {
          description: `${c.schedule} · ${c.app_name ?? ''}${c.last_run_at ? ` · last ${age(c.last_run_at)}` : ''}`,
          iconPath: c.enabled ? new vscode.ThemeIcon('watch') : statusIcon('disabled'),
          tooltip: `${(c.command ?? []).join(' ')}\nSchedule (UTC): ${c.schedule}`,
        },
        ctx,
      ),
  },
  {
    kind: 'config',
    label: 'Configs',
    icon: 'file-code',
    args: ['configs', 'ls'],
    manifestKind: 'Config',
    build: (c, ctx) =>
      resource(
        'config',
        c,
        c.name,
        {
          description: `${plural((c.keys ?? []).length, 'file')}${c.sensitive ? ' · sensitive' : ''}`,
          iconPath: new vscode.ThemeIcon(c.sensitive ? 'lock' : 'file-code'),
        },
        ctx,
        async () =>
          (c.keys ?? []).map((k: string) =>
            leaf(k, {
              iconPath: new vscode.ThemeIcon(c.sensitive ? 'lock' : 'file'),
              description: c.sizes?.[k] !== undefined ? bytes(c.sizes[k]) : undefined,
              contextValue: 'miabi.configKey',
              command: { title: 'Open', command: 'miabi.openConfigKey', arguments: [c.name, k, !!c.sensitive] },
            }),
          ),
      ),
  },
  {
    kind: 'secret',
    label: 'Secrets',
    icon: 'key',
    args: ['secrets', 'ls'],
    manifestKind: 'Secret',
    build: (s, ctx) =>
      resource(
        'secret',
        s,
        s.name,
        {
          description: [`v${s.version ?? 1}`, s.managed ? 'managed' : '', s.description].filter(Boolean).join(' · '),
          iconPath: new vscode.ThemeIcon('key'),
          tooltip: 'Values are never shown here. Use “Reveal and copy” to copy one to the clipboard.',
        },
        ctx,
      ),
  },
  {
    kind: 'stack',
    label: 'Stacks',
    icon: 'layers',
    args: ['stacks', 'ls'],
    manifestKind: 'Stack',
    build: (s, ctx) =>
      resource(
        'stack',
        s,
        s.name,
        {
          description: `${plural(s.app_count ?? 0, 'app')}${s.description ? ' · ' + s.description : ''}`,
          iconPath: new vscode.ThemeIcon('layers'),
        },
        ctx,
      ),
  },
  {
    kind: 'gitops',
    label: 'GitOps',
    icon: 'git-merge',
    args: ['gitops', 'ls'],
    manifestKind: 'GitSource',
    build: (g, ctx) =>
      resource(
        'gitops',
        g,
        g.name,
        {
          description: [g.status?.replace(/_/g, ' '), g.ref && `${g.ref}${g.path && g.path !== '.' ? ':' + g.path : ''}`].filter(Boolean).join(' · '),
          tooltip: [g.repo_url, g.message].filter(Boolean).join('\n'),
          iconPath: gitopsIcon(g.status),
          command: { title: 'Show resource graph', command: 'miabi.showGitOpsGraph', arguments: [g] },
        },
        ctx,
      ),
  },
  {
    kind: 'pipeline',
    label: 'Pipelines',
    icon: 'play-circle',
    args: ['pipeline', 'ls'],
    manifestKind: 'Pipeline',
    build: (p, ctx) =>
      resource(
        'pipeline',
        p,
        p.name,
        {
          description: [p.enabled === false ? 'disabled' : '', p.source].filter(Boolean).join(' · '),
          iconPath: new vscode.ThemeIcon(p.enabled === false ? 'circle-slash' : 'play-circle'),
        },
        ctx,
      ),
  },
  {
    kind: 'repo',
    label: 'Registry',
    icon: 'package',
    args: ['registry', 'ls'],
    build: (r, ctx) =>
      resource(
        'repo',
        r,
        r.name,
        { description: plural(r.tag_count ?? (r.tags ?? []).length, 'tag'), iconPath: new vscode.ThemeIcon('package') },
        ctx,
        async () => (r.tags ?? []).map((t: string) => leaf(t, { iconPath: new vscode.ThemeIcon('tag') })),
      ),
  },
]

function routeNode(r: Item, ctx: Build): Node {
  const host = (r.hosts ?? [])[0]
  const state = !r.enabled ? 'disabled' : r.maintenance?.enabled ? 'maintenance' : r.status
  return resource(
    'route',
    r,
    r.name,
    {
      description: [host ? `${host}${r.path && r.path !== '/' ? r.path : ''}` : '', r.app_name ? `→ ${r.app_name}` : '', state]
        .filter(Boolean)
        .join(' · '),
      iconPath: statusIcon(state),
      tooltip: [(r.hosts ?? []).join(', '), r.status_reason].filter(Boolean).join('\n'),
    },
    ctx,
  )
}

export const KIND_LABELS: Record<string, string> = Object.fromEntries(GROUPS.map((g) => [g.kind, g.label]))

export class WorkspaceTree implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>()
  readonly onDidChangeTreeData = this.emitter.event
  private readonly counts = new Map<string, number>()
  private readonly subs: vscode.Disposable[]

  constructor(
    private readonly state: MiabiState,
    private readonly live: LiveIndex,
    private readonly manifests: ManifestIndex,
  ) {
    this.subs = [
      live.onDidChange(() => this.refresh()),
      state.onDidChange(() => this.refresh()),
      manifests.onDidChange(() => this.refresh()),
    ]
  }

  refresh(): void {
    this.counts.clear()
    this.emitter.fire(undefined)
  }

  getTreeItem(n: Node): vscode.TreeItem {
    return n.item
  }

  async getChildren(n?: Node): Promise<Node[]> {
    if (n) {
      return n.children ? n.children() : []
    }
    const s = this.state
    if (!s.cliVersion) {
      return [message('Install the miabi CLI', 'cloud-download', { title: 'Install', command: 'miabi.installCli' })]
    }
    if (!s.current || s.reach === 'signed-out') {
      return [
        message('Sign in to Miabi…', 'sign-in', { title: 'Sign in', command: 'miabi.signIn' }, s.reachDetail || undefined),
      ]
    }
    if (s.reach === 'unreachable') {
      return [
        message(`Server unreachable — retry`, 'debug-disconnect', { title: 'Retry', command: 'miabi.refresh' }, s.reachDetail),
      ]
    }
    if (!s.current.workspace) {
      return [message('Select a workspace…', 'arrow-swap', { title: 'Switch', command: 'miabi.switchWorkspace' })]
    }
    const pins = await this.pins()
    const groups = GROUPS.map((g) => this.groupNode(g))
    return pins.length ? [this.pinnedNode(pins), ...groups] : groups
  }

  // An older CLI or server has no pins; the view then simply has no Pinned group.
  async pins(): Promise<Pin[]> {
    const res = await this.live.query<Pin>(['pin', 'ls'])
    const supported = res.ok || !res.unsupported
    void vscode.commands.executeCommand('setContext', 'miabi.pinsSupported', supported)
    return res.ok ? res.items : []
  }

  private async pinnedNames(kind: string): Promise<Set<string>> {
    const server = PIN_KINDS[kind]
    if (!server) {
      return new Set()
    }
    return new Set((await this.pins()).filter((p) => p.kind === server).map((p) => p.name))
  }

  private pinnedNode(pins: Pin[]): Node {
    const item = new vscode.TreeItem('Pinned', vscode.TreeItemCollapsibleState.Expanded)
    item.id = `${this.state.key}|group|pinned`
    item.iconPath = new vscode.ThemeIcon('pinned')
    item.contextValue = 'miabi.group.pinned'
    item.description = String(pins.length)
    item.tooltip = 'Pinned by you in this workspace, here and in the web console'
    return new Node(item, async () => {
      const nodes: Node[] = []
      for (const g of GROUPS) {
        const names = pins.filter((p) => p.kind === PIN_KINDS[g.kind]).map((p) => p.name)
        if (!names.length) {
          continue
        }
        const res = await this.live.query<Item>(g.args)
        if (!res.ok) {
          continue
        }
        const ctx: Build = {
          view: this,
          declared: g.manifestKind ? await this.manifests.declared(g.manifestKind) : new Set(),
          pinned: new Set(names),
        }
        for (const i of res.items.filter((i) => names.includes(i.name))) {
          const n = g.build(i, ctx)
          n.item.id = `${this.state.key}|pinned|${g.kind}|${i.name}`
          nodes.push(n)
        }
      }
      return nodes
    })
  }

  private groupNode(g: Group): Node {
    const item = new vscode.TreeItem(g.label, vscode.TreeItemCollapsibleState.Collapsed)
    item.id = `${this.state.key}|group|${g.kind}`
    item.iconPath = new vscode.ThemeIcon(g.icon)
    item.contextValue = `miabi.group.${g.kind}`
    const n = this.counts.get(g.kind)
    item.description = n === undefined ? undefined : String(n)
    const node: Node = new Node(item, async () => {
      const res = await this.live.query<Item>(g.args)
      if (!res.ok) {
        return [failure(res, g.label.toLowerCase())]
      }
      const ctx: Build = {
        view: this,
        declared: g.manifestKind ? await this.manifests.declared(g.manifestKind) : new Set(),
        pinned: await this.pinnedNames(g.kind),
      }
      if (this.counts.get(g.kind) !== res.items.length) {
        this.counts.set(g.kind, res.items.length)
        setTimeout(() => this.emitter.fire(node), 0)
      }
      const nodes = res.items
        .slice()
        .sort(
          (a, b) =>
            Number(ctx.pinned.has(b.name)) - Number(ctx.pinned.has(a.name)) ||
            String(a.name).localeCompare(String(b.name)),
        )
        .map((i) => g.build(i, ctx))
      const extra = g.extra?.(ctx) ?? []
      return nodes.length || extra.length ? [...nodes, ...extra] : [message(`No ${g.label.toLowerCase()}`, 'info')]
    })
    return node
  }

  async deployments(app: string): Promise<Node[]> {
    const res = await this.live.query<Item>(['apps', 'deployments', app], 15_000)
    if (!res.ok) return [failure(res, 'deployments')]
    return res.items.slice(0, 30).map((d) =>
      leaf(`#${d.number}`, {
        description: [d.status, d.trigger, d.strategy, age(d.created_at), d.current ? 'current' : ''].filter(Boolean).join(' · '),
        iconPath: statusIcon(d.status),
        tooltip: [d.image, d.error].filter(Boolean).join('\n'),
      }),
    )
  }

  async releases(app: string): Promise<Node[]> {
    const res = await this.live.query<Item>(['apps', 'releases', app], 15_000)
    if (!res.ok) return [failure(res, 'releases')]
    return res.items.slice(0, 30).map((r) =>
      leaf(`v${r.version}`, {
        description: [r.active ? 'active' : '', age(r.created_at)].filter(Boolean).join(' · '),
        iconPath: new vscode.ThemeIcon(r.active ? 'star-full' : 'tag'),
        tooltip: [r.image, r.digest].filter(Boolean).join('\n'),
      }),
    )
  }

  async env(app: string): Promise<Node[]> {
    const res = await this.live.query<Item>(['apps', 'env', 'ls', app], 15_000)
    if (!res.ok) return [failure(res, 'environment')]
    if (!res.items.length) return [message('No variables', 'info')]
    return res.items
      .slice()
      .sort((a, b) => String(a.key).localeCompare(String(b.key)))
      .map((e) =>
        leaf(e.key, {
          iconPath: new vscode.ThemeIcon(e.is_secret ? 'lock' : 'symbol-variable'),
          description: e.is_secret ? 'secret' : undefined,
          tooltip: 'Values are not shown in the editor.',
          contextValue: 'miabi.envKey',
        }),
      )
  }

  async routesOf(app: string): Promise<Node[]> {
    const res = await this.live.query<Item>(['routes', 'ls'])
    if (!res.ok) return [failure(res, 'routes')]
    const ctx: Build = { view: this, declared: await this.manifests.declared('Route'), pinned: new Set() }
    const mine = res.items.filter((r) => r.app_name === app)
    return mine.length ? mine.map((r) => routeNode(r, ctx)) : [message('No routes', 'info')]
  }

  async volumeBackups(volume: string): Promise<Node[]> {
    const res = await this.live.query<Item>(['volumes', 'backups', volume], 15_000)
    if (!res.ok) return [failure(res, 'backups')]
    if (!res.items.length) return [message('No backups', 'info')]
    return res.items.slice(0, 30).map((b) =>
      leaf(b.ref || `#${b.id}`, {
        description: [b.status, bytes(b.size_bytes), age(b.created_at), b.encrypted ? 'encrypted' : '']
          .filter(Boolean)
          .join(' · '),
        iconPath: statusIcon(b.status),
        tooltip: b.error || undefined,
      }),
    )
  }

  async logicalDatabases(instance: string): Promise<Node[]> {
    const res = await this.live.query<Item>(['db', 'databases', instance], 30_000)
    if (!res.ok) return [failure(res, 'databases')]
    if (!res.items.length) return [message('No databases', 'info')]
    return res.items.map((d) => {
      const item = new vscode.TreeItem(d.name, vscode.TreeItemCollapsibleState.None)
      item.description = [d.username, d.status, d.size_bytes ? bytes(d.size_bytes) : ''].filter(Boolean).join(' · ')
      item.iconPath = statusIcon(d.status)
      item.contextValue = 'miabi.logicalDb'
      return new Node(item, undefined, 'logicalDb', d)
    })
  }

  async jobRuns(): Promise<Node[]> {
    const res = await this.live.query<Item>(['jobs', 'runs'], 15_000)
    if (!res.ok) return [failure(res, 'job runs')]
    if (!res.items.length) return [message('No runs yet', 'info')]
    return res.items.slice(0, 50).map((r) =>
      leaf(`${r.name} #${r.id}`, {
        description: [r.status, r.app_name, r.source, age(r.started_at ?? r.created_at)].filter(Boolean).join(' · '),
        iconPath: statusIcon(r.status),
        tooltip: r.error || (r.command ?? []).join(' '),
      }),
    )
  }

  dispose(): void {
    this.subs.forEach((s) => s.dispose())
    this.emitter.dispose()
  }
}

function failure(res: Extract<LiveResult<unknown>, { ok: false }>, what: string): Node {
  if (res.unsupported) {
    return message(`Update the miabi CLI to list ${what}`, 'cloud-download', undefined, res.message)
  }
  const scope = missingScope(res.message)
  if (scope) {
    return message(`This token lacks the "${scope}" scope`, 'key', { title: 'Fix', command: 'miabi.scopeHelp', arguments: [res.message] }, res.message)
  }
  return message(res.message.split('\n')[0], 'error', { title: 'Retry', command: 'miabi.refresh' }, res.message)
}
