// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import type * as vscode from 'vscode'

export interface FieldDiff {
  field: string
  from?: string
  to?: string
}

export interface PlanChange {
  action: 'create' | 'update' | 'delete' | 'noop' | string
  kind: string
  name: string
  reason?: string
  fields?: FieldDiff[]
}

export interface Plan {
  changes: PlanChange[]
  warnings?: string[]
}

const SYMBOL: Record<string, string> = { create: '+', update: '~', delete: '-' }
const ICON: Record<string, string> = { create: '$(diff-added)', update: '$(diff-modified)', delete: '$(diff-removed)' }

export function value(v: string | undefined, max = 40): string {
  if (!v) {
    return '∅'
  }
  return [...v].length > max ? [...v].slice(0, max - 1).join('') + '…' : v
}

export function fieldLine(f: FieldDiff, max?: number): string {
  return `${f.field}: ${value(f.from, max)} → ${value(f.to, max)}`
}

// A lens line stays short: the first few fields, then a count of the rest.
export function lensTitle(c: PlanChange, shown = 3): string {
  const icon = ICON[c.action] ?? '$(circle-outline)'
  const fields = c.fields ?? []
  if (c.action !== 'update' || fields.length === 0) {
    return `${icon} plan: ${c.action}`
  }
  const head = fields.slice(0, shown).map((f) => fieldLine(f, 24))
  const more = fields.length > shown ? ` · +${fields.length - shown} more` : ''
  return `${icon} plan: ${head.join(' · ')}${more}`
}

export function renderPlan(plan: Plan): string {
  const warnings = (plan.warnings ?? []).map((w) => `! ${w}\n`).join('')
  return renderChanges(plan) + (warnings && `\n${warnings}`)
}

function renderChanges(plan: Plan): string {
  const changes = plan.changes.filter((c) => c.action !== 'noop')
  if (changes.length === 0) {
    return 'No changes — the workspace already matches the manifest.\n'
  }
  const lines: string[] = []
  for (const c of changes) {
    lines.push(`${SYMBOL[c.action] ?? ' '} ${c.action} ${c.kind} ${c.name}${c.reason ? ` (${c.reason})` : ''}`)
    for (const f of c.fields ?? []) {
      lines.push(`      ${fieldLine(f, 80)}`)
    }
  }
  const count = (a: string): number => changes.filter((c) => c.action === a).length
  lines.push('', `Plan: ${count('create')} to create, ${count('update')} to update, ${count('delete')} to delete.`)
  return lines.join('\n') + '\n'
}

export function planSummary(plan: Plan): string {
  const changes = plan.changes.filter((c) => c.action !== 'noop')
  const parts = (['create', 'update', 'delete'] as const)
    .map((a) => [a, changes.filter((c) => c.action === a).length] as const)
    .filter(([, n]) => n > 0)
    .map(([a, n]) => `${n} to ${a}`)
  const warnings = plan.warnings?.length ?? 0
  return [
    ...(parts.length ? parts : ['no changes']),
    ...(warnings ? [`${warnings} warning${warnings === 1 ? '' : 's'}`] : []),
  ].join(', ')
}

// Kept per document version, so editing the file drops a plan that no longer describes it.
export class PlanStore {
  private readonly plans = new Map<string, { version: number; plan: Plan }>()
  private readonly listeners: (() => void)[] = []

  onDidChange(fn: () => void): void {
    this.listeners.push(fn)
  }

  set(doc: Pick<vscode.TextDocument, 'uri' | 'version'>, plan: Plan): void {
    this.plans.set(doc.uri.toString(), { version: doc.version, plan })
    this.listeners.forEach((l) => l())
  }

  get(doc: Pick<vscode.TextDocument, 'uri' | 'version'>): Plan | undefined {
    const hit = this.plans.get(doc.uri.toString())
    return hit && hit.version === doc.version ? hit.plan : undefined
  }

  clear(uri?: vscode.Uri): void {
    if (uri) {
      this.plans.delete(uri.toString())
    } else {
      this.plans.clear()
    }
    this.listeners.forEach((l) => l())
  }
}
