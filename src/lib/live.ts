// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode'
import { CliMissingError, Runner, cleanError } from './run'

export const LIVE_SCHEME = 'miabi-live'

export interface ContextView {
  name: string
  current: boolean
  server: string
  user?: string
  workspace?: string
  app?: string
}

export type Reach = 'unknown' | 'ok' | 'signed-out' | 'unreachable'

export class MiabiState implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>()
  readonly onDidChange = this.emitter.event
  contexts: ContextView[] = []
  current: ContextView | undefined
  cliVersion: string | undefined
  reach: Reach = 'unknown'
  reachDetail = ''
  private reachToken = 0

  constructor(private readonly cli: Runner) {}

  get key(): string {
    return this.current ? `${this.current.name}/${this.current.workspace ?? ''}` : ''
  }

  // Reads the CLI's local config only; reachability is checked afterwards so the status bar never waits on the network.
  async refresh(): Promise<void> {
    this.cliVersion = await this.cli.version()
    if (!this.cliVersion) {
      this.contexts = []
      this.current = undefined
      this.reach = 'unknown'
      this.emitter.fire()
      return
    }
    try {
      this.contexts = await this.cli.json<ContextView[]>(['context', 'list'])
    } catch {
      this.contexts = []
    }
    const before = this.key
    this.current = this.contexts.find((c) => c.current)
    if (!this.current) {
      this.reach = 'signed-out'
      this.reachDetail = 'No current context. Run `miabi login`.'
    } else if (this.key !== before || this.reach === 'unknown') {
      this.reach = 'unknown'
      void this.checkReach()
    }
    this.emitter.fire()
  }

  async checkReach(): Promise<void> {
    const token = ++this.reachToken
    let reach: Reach
    let detail = ''
    try {
      const res = await this.cli.run(['whoami', '--output', 'json'])
      if (res.code === 0) {
        reach = 'ok'
      } else {
        detail = cleanError(res)
        reach = /401|403|unauthori[sz]ed|token|log ?in|sign ?in|expired|credential/i.test(detail)
          ? 'signed-out'
          : 'unreachable'
      }
    } catch (err) {
      reach = 'unreachable'
      detail = err instanceof CliMissingError ? err.message : String(err)
    }
    if (token !== this.reachToken) {
      return
    }
    this.reach = reach
    this.reachDetail = detail
    this.emitter.fire()
  }

  dispose(): void {
    this.emitter.dispose()
  }
}

export type LiveResult<T> =
  | { ok: true; items: T[] }
  | { ok: false; unsupported: boolean; message: string }

// Kinds the CLI can list; manifest kinds missing here (Middleware, Registry, GitSource…) have no live view.
export const LISTS: Record<string, string[]> = {
  Application: ['apps', 'ls'],
  DatabaseInstance: ['db', 'ls'],
  Volume: ['volumes', 'ls'],
  Route: ['routes', 'ls'],
  Domain: ['domains', 'ls'],
  Certificate: ['certificates', 'ls'],
  Job: ['jobs', 'ls'],
  CronJob: ['cronjobs', 'ls'],
  Config: ['configs', 'ls'],
  Secret: ['secrets', 'ls'],
  Stack: ['stacks', 'ls'],
  Pipeline: ['pipeline', 'ls'],
}

// A SealedSecret lands in the vault as a Secret of the same name.
const LIVE_KIND: Record<string, string> = { SealedSecret: 'Secret' }

export function liveKindOf(kind: string): string | undefined {
  const k = LIVE_KIND[kind] ?? kind
  return LISTS[k] ? k : undefined
}

export class LiveIndex implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>()
  readonly onDidChange = this.emitter.event
  private cache = new Map<string, { at: number; value: Promise<LiveResult<unknown>> }>()
  private key = ''
  private hasFailures = false
  private readonly sub: vscode.Disposable

  constructor(
    private readonly cli: Runner,
    private readonly state: MiabiState,
  ) {
    this.sub = state.onDidChange(() => {
      if (state.key !== this.key) {
        this.key = state.key
        this.invalidate()
      } else if (state.reach === 'ok' && this.hasFailures) {
        this.invalidate()
      }
    })
  }

  get available(): boolean {
    return this.state.reach === 'ok'
  }

  list<T>(kind: string, ttlMs = 60_000): Promise<LiveResult<T>> {
    return this.query<T>(LISTS[kind], ttlMs)
  }

  query<T>(args: string[], ttlMs = 60_000): Promise<LiveResult<T>> {
    const key = `${this.key}|${args.join(' ')}`
    const hit = this.cache.get(key)
    if (hit && Date.now() - hit.at < ttlMs) {
      return hit.value as Promise<LiveResult<T>>
    }
    const value = this.cli
      .json<T[] | null>(args)
      .then((items): LiveResult<T> => ({ ok: true, items: items ?? [] }))
      .catch((err: Error): LiveResult<T> => {
        const unsupported = /unknown command/i.test(err.message)
        // A CLI that lacks a command keeps lacking it, so only real failures warrant a refetch on reconnect.
        this.hasFailures ||= !unsupported
        return { ok: false, unsupported, message: err.message }
      })
    this.cache.set(key, { at: Date.now(), value })
    return value
  }

  async names(kind: string): Promise<Set<string> | undefined> {
    const live = liveKindOf(kind)
    if (!live || !this.available) {
      return undefined
    }
    const res = await this.list<{ name: string }>(live)
    return res.ok ? new Set(res.items.map((i) => i.name)) : undefined
  }

  invalidate(): void {
    this.cache.clear()
    this.hasFailures = false
    this.emitter.fire()
  }

  dispose(): void {
    this.sub.dispose()
    this.emitter.dispose()
  }
}

export function consoleUrl(state: MiabiState, path: string): vscode.Uri | undefined {
  const cur = state.current
  if (!cur?.server) {
    return undefined
  }
  const base = cur.server.replace(/\/+$/, '')
  const query = cur.workspace ? `?workspace=${encodeURIComponent(cur.workspace)}` : ''
  return vscode.Uri.parse(`${base}/${path.replace(/^\/+/, '')}${query}`)
}
