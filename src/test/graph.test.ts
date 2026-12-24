// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as assert from 'assert'
import { test } from 'node:test'
import { consolePath, documents, hostsOf, layout, localGraph, nodeAtLine, NODE_HEIGHT, NODE_WIDTH, withTopology } from '../lib/graph'

const GUESTBOOK = `apiVersion: miabi.io/v1
kind: Volume
metadata:
  name: guestbook-data
spec:
  size: 1Gi
---
apiVersion: miabi.io/v1
kind: Database
metadata:
  name: guestbook-db
spec:
  engine: postgres
---
apiVersion: miabi.io/v1
kind: Application
metadata:
  name: guestbook
spec:
  image: miabi/guestbook
  stack: shop
  env:
    DATABASE_URL: "{{ .databases.guestbook-db.uri }}"
    ADMIN_TOKEN: "\${{ secrets.admin-token }}"
  mounts:
    - volume: guestbook-data
      path: /data
---
apiVersion: miabi.io/v1
kind: Domain
metadata: {name: example.com}
---
apiVersion: miabi.io/v1
kind: Route
metadata:
  name: guestbook
spec:
  app: guestbook
  hosts:
    - www.example.com
`

const edges = (text: string) =>
  localGraph([{ file: 'a.yaml', text }])
    .edges.map((e) => `${e.from} -${e.type}-> ${e.to}`)
    .sort()

test('documents keep the line each one starts on', () => {
  const docs = documents('kind: A\n---\nkind: B\nmetadata: {name: b}\n---\n')
  assert.deepStrictEqual(
    docs.map((d) => d.startLine),
    [0, 2],
  )
})

test('edges follow the server rules and names', () => {
  assert.deepStrictEqual(edges(GUESTBOOK), [
    'Application/guestbook -database-> Database/guestbook-db',
    'Application/guestbook -mount-> Volume/guestbook-data',
    'Application/guestbook -secret-> Secret/admin-token',
    'Application/guestbook -stack-> Stack/shop',
    'Route/guestbook -domain-> Domain/example.com',
    'Route/guestbook -route-> Application/guestbook',
  ])
})

test('declared nodes carry their file and line; undeclared targets are external', () => {
  const g = localGraph([{ file: 'a.yaml', text: GUESTBOOK }])
  const app = g.nodes.find((n) => n.key === 'Application/guestbook')!
  assert.strictEqual(app.file, 'a.yaml')
  assert.strictEqual(app.line, 15)
  assert.strictEqual(app.external, undefined)
  assert.strictEqual(g.nodes.find((n) => n.key === 'Secret/admin-token')!.external, 'unknown')
  assert.strictEqual(g.nodes.find((n) => n.key === 'Stack/shop')!.external, 'unknown')
})

test('a secret reference resolves to a sealed secret of that name', () => {
  const text = `kind: SealedSecret
metadata: {name: token}
---
kind: Application
metadata: {name: web}
spec:
  env:
    T: "\${{ secrets.token }}"
`
  assert.deepStrictEqual(edges(text), ['Application/web -secret-> SealedSecret/token'])
})

test('hosts in block and flow style', () => {
  assert.deepStrictEqual(hostsOf('spec:\n  hosts:\n    - a.example.com # main\n    - b.example.com\n  app: x\n'), ['a.example.com', 'b.example.com'])
  assert.deepStrictEqual(hostsOf('spec:\n  hosts: [a.example.com, "b.example.com"]\n'), ['a.example.com', 'b.example.com'])
})

test('jobs and self references', () => {
  const text = `kind: Application
metadata: {name: web}
spec:
  env:
    SELF: "{{ .applications.web.url }}"
---
kind: CronJob
metadata: {name: nightly}
spec:
  app: web
---
kind: Job
metadata: {name: migrate}
spec:
  app: web
`
  assert.deepStrictEqual(edges(text), ['CronJob/nightly -schedule-> Application/web', 'Job/migrate -run-> Application/web'])
})

test('live status and server-only edges are layered on', () => {
  const g = withTopology(localGraph([{ file: 'a.yaml', text: GUESTBOOK }]), {
    nodes: [
      { key: 'Application/guestbook', kind: 'Application', name: 'guestbook', status: 'out_of_sync', live_id: 7, health: 'running', fields: [{ field: 'resources.memory', from: '64Mi', to: '128Mi' }] },
      { key: 'Database/guestbook-db', kind: 'Database', name: 'guestbook-db', status: 'missing' },
    ],
    edges: [
      { from: 'Application/guestbook', to: 'Database/guestbook-db', type: 'database' },
      { from: 'Volume/guestbook-data', to: 'Database/guestbook-db', type: 'made-up' },
    ],
  })
  const app = g.nodes.find((n) => n.key === 'Application/guestbook')!
  assert.strictEqual(app.status, 'out_of_sync')
  assert.strictEqual(app.liveId, 7)
  assert.strictEqual(app.fields?.[0].to, '128Mi')
  assert.strictEqual(g.nodes.find((n) => n.key === 'Database/guestbook-db')!.status, 'missing')
  assert.strictEqual(g.edges.filter((e) => e.from === 'Application/guestbook' && e.to === 'Database/guestbook-db').length, 1)
  assert.ok(g.edges.some((e) => e.type === 'made-up'))
})

test('layout puts consumers left of what they use, without overlaps', () => {
  const g = localGraph([{ file: 'a.yaml', text: GUESTBOOK }])
  const { positions, width, height } = layout(g)
  const p = (k: string) => positions[k]
  assert.ok(p('Route/guestbook').x < p('Application/guestbook').x)
  assert.ok(p('Application/guestbook').x < p('Volume/guestbook-data').x)
  const boxes = Object.values(positions)
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]
      const b = boxes[j]
      const overlap = Math.abs(a.x - b.x) < NODE_WIDTH && Math.abs(a.y - b.y) < NODE_HEIGHT
      assert.ok(!overlap, `nodes overlap at ${JSON.stringify(a)} and ${JSON.stringify(b)}`)
    }
  }
  assert.ok(width >= NODE_WIDTH && height >= NODE_HEIGHT)
})

test('top-to-bottom layout puts consumers above what they use', () => {
  const { direction, positions } = layout(localGraph([{ file: 'a.yaml', text: GUESTBOOK }]), 'TB')
  assert.strictEqual(direction, 'TB')
  assert.ok(positions['Route/guestbook'].y < positions['Application/guestbook'].y)
  assert.ok(positions['Application/guestbook'].y < positions['Volume/guestbook-data'].y)
})

test('layout survives a cycle', () => {
  const text = `kind: Application
metadata: {name: a}
spec:
  env: {B: "{{ .applications.b.url }}"}
---
kind: Application
metadata: {name: b}
spec:
  env: {A: "{{ .applications.a.url }}"}
`
  const { positions } = layout(localGraph([{ file: 'x.yaml', text }]))
  assert.notStrictEqual(positions['Application/a'].x, positions['Application/b'].x)
})

test('the cursor maps to the resource of its document', () => {
  const g = localGraph([{ file: 'a.yaml', text: GUESTBOOK }])
  assert.strictEqual(nodeAtLine(g, 'a.yaml', 20, GUESTBOOK), 'Application/guestbook')
  assert.strictEqual(nodeAtLine(g, 'a.yaml', 0, GUESTBOOK), 'Volume/guestbook-data')
  assert.strictEqual(nodeAtLine(g, 'b.yaml', 20, GUESTBOOK), undefined)
})

test('console paths match the console routes', () => {
  assert.strictEqual(consolePath('Application', 7), 'apps/7')
  assert.strictEqual(consolePath('Application'), undefined)
  assert.strictEqual(consolePath('SealedSecret'), 'secrets')
  assert.strictEqual(consolePath('Middleware'), undefined)
})

test('certificates link to their domain, key and what serves them', () => {
  const text = `kind: Domain
metadata: {name: example.com}
spec: { tls: { certificate: wild } }
---
kind: Certificate
metadata: {name: wild}
spec: { acme: { domain: example.com, wildcard: true } }
---
kind: SealedSecret
metadata: {name: partner-key}
---
kind: Certificate
metadata: {name: partner}
spec: { import: { keySecretRef: partner-key } }
---
kind: Route
metadata: {name: web}
spec:
  hosts: [www.example.com]
  tls: { certificate: partner }
`
  assert.deepStrictEqual(edges(text), [
    'Certificate/partner -secret-> SealedSecret/partner-key',
    'Certificate/wild -issued-for-> Domain/example.com',
    'Domain/example.com -certificate-> Certificate/wild',
    'Route/web -certificate-> Certificate/partner',
    'Route/web -domain-> Domain/example.com',
  ])
  const { positions } = layout(localGraph([{ file: 'a.yaml', text }]))
  assert.ok(positions['Domain/example.com'].x < positions['Certificate/wild'].x)
})
