// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as assert from 'assert'
import { test } from 'node:test'
import { lensTitle, Plan, planSummary, PlanStore, renderPlan } from '../lib/plan'

const plan: Plan = {
  changes: [
    { action: 'update', kind: 'Volume', name: 'data', reason: 'live state differs from desired', fields: [{ field: 'size', from: '1Gi', to: '2Gi' }] },
    { action: 'create', kind: 'Route', name: 'web' },
    { action: 'noop', kind: 'Config', name: 'banner' },
    {
      action: 'update',
      kind: 'Application',
      name: 'web',
      fields: [
        { field: 'resources.memory', from: '64Mi', to: '128Mi' },
        { field: 'env.DEBUG', to: '1' },
        { field: 'image', from: 'nginx', to: 'x'.repeat(50) },
        { field: 'tag', from: '1.27', to: '1.28' },
      ],
    },
  ],
}

test('renders every change with its fields and a count', () => {
  const text = renderPlan(plan)
  assert.match(text, /~ update Volume data \(live state differs from desired\)\n {6}size: 1Gi → 2Gi/)
  assert.match(text, /\+ create Route web/)
  assert.match(text, /env\.DEBUG: ∅ → 1/)
  assert.doesNotMatch(text, /banner/)
  assert.match(text, /Plan: 1 to create, 2 to update, 0 to delete\./)
  assert.strictEqual(renderPlan({ changes: [plan.changes[2]] }), 'No changes — the workspace already matches the manifest.\n')
})

test('warnings follow the plan, even when nothing changes', () => {
  const text = renderPlan({ changes: [], warnings: ['route "web": certificate "c" does not cover a.example.com'] })
  assert.match(text, /^No changes[^\n]*\n\n! route "web": certificate "c" does not cover a\.example\.com\n$/)
  assert.strictEqual(planSummary({ changes: [], warnings: ['a'] }), 'no changes, 1 warning')
  assert.strictEqual(planSummary({ ...plan, warnings: ['a', 'b'] }), '1 to create, 2 to update, 2 warnings')
})

test('lens titles stay short', () => {
  assert.strictEqual(lensTitle(plan.changes[0]), '$(diff-modified) plan: size: 1Gi → 2Gi')
  assert.strictEqual(lensTitle(plan.changes[1]), '$(diff-added) plan: create')
  const app = lensTitle(plan.changes[3])
  assert.match(app, /resources\.memory: 64Mi → 128Mi · env\.DEBUG: ∅ → 1 · image: nginx → x{23}… · \+1 more$/)
  assert.strictEqual(lensTitle({ action: 'update', kind: 'App', name: 'a' }), '$(diff-modified) plan: update')
})

test('summary counts only real changes', () => {
  assert.strictEqual(planSummary(plan), '1 to create, 2 to update')
  assert.strictEqual(planSummary({ changes: [] }), 'no changes')
})

test('a plan is dropped once the document changes', () => {
  const store = new PlanStore()
  const uri = { toString: () => 'file:///a.yaml' } as never
  let fired = 0
  store.onDidChange(() => fired++)
  store.set({ uri, version: 3 }, plan)
  assert.ok(store.get({ uri, version: 3 }))
  assert.strictEqual(store.get({ uri, version: 4 }), undefined)
  store.clear(uri)
  assert.strictEqual(store.get({ uri, version: 3 }), undefined)
  assert.strictEqual(fired, 2)
})
