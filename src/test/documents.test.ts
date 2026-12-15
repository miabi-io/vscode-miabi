// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as assert from 'assert'
import { test } from 'node:test'
import { documentsMatching, splitDocuments } from '../lib/manifest'

const app = 'apiVersion: miabi.io/v1\nkind: Application\nmetadata:\n  name: web\n'
const vol = 'apiVersion: miabi.io/v1\nkind: Volume\nmetadata:\n  name: web-data\n'
const db = 'apiVersion: miabi.io/v1\nkind: Database\nmetadata:\n  name: web-db\n'

test('splits documents on separators, keeping comments and dropping empty ones', () => {
  const docs = splitDocuments(`# the web app\n${app}--- # data\n${vol}---\n\n---\n`)
  assert.strictEqual(docs.length, 2)
  assert.ok(docs[0].startsWith('# the web app'))
  assert.ok(docs[1].includes('kind: Volume'))
})

test('a file holding only exported resources is diffed whole', () => {
  const m = documentsMatching(`${app}---\n${vol}`, `---\n${vol}---\n${app}`)
  assert.strictEqual(m.whole, true)
})

test('unrelated documents are left out of the comparison', () => {
  const m = documentsMatching(`${db}---\n${app}`, `---\n${app}`)
  assert.strictEqual(m.whole, false)
  assert.strictEqual(m.text, app)
})

test('CRLF files split too', () => {
  assert.strictEqual(splitDocuments(`${app}---\r\n${vol}`.replace(/\n/g, '\r\n')).length, 2)
})
