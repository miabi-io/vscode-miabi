// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as assert from 'assert'
import { test } from 'node:test'
import { flavourOf, isManifest, referenceAt, referenceBeingTyped, referencesIn } from '../lib/manifest'

const refs = (text: string) => referencesIn(text).map((r) => `${r.kind}/${r.name}`)

test('a pipeline is its own flavour, never a manifest', () => {
  const text = 'apiVersion: miabi.io/v1\nkind: Pipeline\nmetadata: {name: web}\nsteps: []\n'
  assert.strictEqual(flavourOf(text), 'pipeline')
  assert.ok(!isManifest({ languageId: 'yaml', getText: () => text }))
  assert.strictEqual(flavourOf('apiVersion: miabi.io/v1\nkind: Route\n'), 'manifest')
})

test('keyed references in block and flow style', () => {
  const text = `kind: Route
spec:
  app: web
  middlewares: [force-https, compression]
---
kind: Application
spec:
  registry: ghcr
  mounts:
    - volume: web-data
      path: /data
    - { config: app-conf, key: app.conf, path: /etc/app.conf }
---
kind: GitSource
spec:
  repository: acme-github
---
kind: GitRepository
spec:
  secretRef: github-token
`
  assert.deepStrictEqual(refs(text), [
    'Application/web',
    'Middleware/force-https',
    'Middleware/compression',
    'Registry/ghcr',
    'Volume/web-data',
    'Config/app-conf',
    'GitRepository/acme-github',
    'Secret/github-token',
  ])
})

test('block-style middleware lists end at the next key', () => {
  const text = 'spec:\n  middlewares:\n    - force-https\n    - compression # gzip\n  hosts: [a.example.com]\n'
  assert.deepStrictEqual(refs(text), ['Middleware/force-https', 'Middleware/compression'])
})

test('secret interpolation anywhere in a value', () => {
  const text = 'env:\n  TOKEN: "${{ secrets.GHCR_TOKEN }}"\n  URL: "pg://u:${{secrets.db-pass}}@h"\n'
  assert.deepStrictEqual(refs(text), ['Secret/GHCR_TOKEN', 'Secret/db-pass'])
})

test('comments and non-reference keys are ignored', () => {
  assert.deepStrictEqual(refs('  # app: ghost\n  image: nginx\n  appName: x\n'), [])
})

test('reference positions point at the name', () => {
  const text = 'spec:\n  app: web\n  env: { K: "${{ secrets.KEY }}" }\n'
  const app = referenceAt(text, 1, 8)!
  assert.strictEqual(app.name, 'web')
  assert.strictEqual(text.split('\n')[1].slice(app.start, app.end), 'web')
  const secret = referencesIn(text).find((r) => r.kind === 'Secret')!
  assert.strictEqual(text.split('\n')[2].slice(secret.start, secret.end), 'KEY')
  assert.strictEqual(referenceAt(text, 1, 2), undefined)
})

test('completion knows what is being typed', () => {
  assert.deepStrictEqual(referenceBeingTyped('  app: we'), { kind: 'Application', partial: 'we' })
  assert.deepStrictEqual(referenceBeingTyped('    - volume: '), { kind: 'Volume', partial: '' })
  assert.deepStrictEqual(referenceBeingTyped('  TOKEN: "${{ secrets.GH'), { kind: 'Secret', partial: 'GH' })
  assert.deepStrictEqual(referenceBeingTyped('  - { config: ap'), { kind: 'Config', partial: 'ap' })
  assert.strictEqual(referenceBeingTyped('  image: ngi'), undefined)
  assert.strictEqual(referenceBeingTyped('  appName: x'), undefined)
})

test('certificate and domain are references only where they name a resource', () => {
  const text = `kind: Domain
metadata: {name: example.com}
spec:
  tls:
    certificate: example-wildcard
---
kind: Certificate
metadata: {name: example-wildcard}
spec:
  acme:
    domain: Example.com
---
kind: Certificate
metadata: {name: partner}
spec:
  import:
    keySecretRef: partner-key
    certificate: MIIB
---
kind: Route
spec:
  tls: { certificate: partner }
---
kind: Config
spec:
  data:
    app.yaml: |
      domain: example.org
      certificate: server.crt
`
  assert.deepStrictEqual(refs(text), [
    'Certificate/example-wildcard',
    'Domain/example.com',
    'Secret/partner-key',
    'Certificate/partner',
  ])
})

test('a line takes the kind of its own resource, inlined in a Project or declared below it', () => {
  const project = `kind: Project
spec:
  resources:
    - kind: Certificate
      spec: { acme: { domain: example.com } }
    - kind: Config
      spec: { data: { domain: example.org } }
`
  assert.deepStrictEqual(refs(project), ['Domain/example.com'])
  assert.deepStrictEqual(refs('kind: Config\n---\nspec:\n  tls:\n    certificate: c\nkind: Domain\n'), ['Certificate/c'])
})

test('completion of certificate and domain depends on the kind', () => {
  assert.deepStrictEqual(referenceBeingTyped('    certificate: ex', 'Domain'), { kind: 'Certificate', partial: 'ex' })
  assert.deepStrictEqual(referenceBeingTyped('    domain: ', 'Certificate'), { kind: 'Domain', partial: '' })
  assert.deepStrictEqual(referenceBeingTyped('    keySecretRef: ', 'Certificate'), { kind: 'Secret', partial: '' })
  assert.strictEqual(referenceBeingTyped('    certificate: ', 'Certificate'), undefined)
  assert.strictEqual(referenceBeingTyped('    domain: x', 'Config'), undefined)
})
