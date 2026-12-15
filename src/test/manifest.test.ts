// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as assert from 'assert'
import { test } from 'node:test'
import { appsIn, resources } from '../lib/manifest'

const bundle = `apiVersion: miabi.io/v1
kind: Volume
metadata:
  name: web-data
spec: {}
---
apiVersion: miabi.io/v1
kind: Application
metadata:
  name: web
spec:
  image: nginx
  mounts:
    - volume: web-data
      path: /data
---
apiVersion: miabi.io/v1
kind: Application
metadata:
  name: worker
spec:
  image: nginx
`

const names = (text: string) => resources(text).map((r) => `${r.kind}/${r.name}`)

test('resources finds every document', () => {
  assert.deepStrictEqual(names(bundle), ['Volume/web-data', 'Application/web', 'Application/worker'])
})

test('appsIn returns only the deployable ones', () => {
  assert.deepStrictEqual(appsIn(bundle).map((a) => a.name), ['web', 'worker'])
})

test('an incomplete document mid-edit yields no phantom resource', () => {
  assert.deepStrictEqual(resources('apiVersion: miabi.io/v1\nkind: Applica\n'), [])
})

test('lens anchors on the kind line', () => {
  const lines = bundle.split('\n')
  for (const r of resources(bundle)) {
    assert.match(lines[r.line], new RegExp(`^kind:\\s*${r.kind}`))
  }
})

test('metadata before kind still names the resource', () => {
  const text = 'apiVersion: miabi.io/v1\nmetadata:\n  name: web\n  labels:\n    name: other\nkind: Application\nspec:\n  ports:\n    - container: 80\n      name: http\n'
  assert.deepStrictEqual(names(text), ['Application/web'])
})

test('a spec name never stands in for a missing metadata name', () => {
  const text = 'apiVersion: miabi.io/v1\nkind: Application\nspec:\n  ports:\n    - container: 80\n      name: http\n'
  assert.deepStrictEqual(resources(text), [])
})

test('flow-style metadata is read', () => {
  const text = 'apiVersion: miabi.io/v1\nkind: Middleware\nmetadata: { name: api-ratelimit }\n---\nkind: Route\nmetadata: {labels: {a: b}, name: "web"}\n'
  assert.deepStrictEqual(names(text), ['Middleware/api-ratelimit', 'Route/web'])
})

test("a Project's nested resources are not top-level resources", () => {
  const text = `apiVersion: miabi.io/v1
kind: Project
metadata:
  name: shop
spec:
  resources:
    - apiVersion: miabi.io/v1
      kind: Application
      metadata:
        name: web
`
  assert.deepStrictEqual(names(text), ['Project/shop'])
})

test('comments and CRLF line endings are tolerated', () => {
  const text = '# deploy\r\n---\r\napiVersion: miabi.io/v1\r\nkind: Volume # storage\r\nmetadata:\r\n# owner: ops\r\n  name: data\r\n'
  assert.deepStrictEqual(names(text), ['Volume/data'])
})
