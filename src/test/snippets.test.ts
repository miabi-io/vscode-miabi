// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as assert from 'assert'
import * as fs from 'fs'
import * as path from 'path'
import { test } from 'node:test'
import { atLineStart, parseSnippets, previewOf } from '../lib/snippets'

test('every shipped snippet is labelled with its name', () => {
  const snippets = parseSnippets(fs.readFileSync(path.join(__dirname, '..', '..', 'snippets', 'miabi.json'), 'utf8'))
  const secret = snippets.find((s) => s.label === 'Miabi Secret')
  assert.ok(secret)
  assert.ok(secret.prefixes.includes('miabi-secret'))
  assert.ok(snippets.every((s) => s.label.startsWith('Miabi ') && s.body.length > 0))
})

test('preview fills placeholders with their defaults', () => {
  const body = 'name: ${1:guestbook}\nmode: ${2|acme,custom|}\nkey: "\\${{ secrets.${3:TOKEN} }}"\n$0'
  assert.strictEqual(previewOf(body), 'name: guestbook\nmode: acme\nkey: "${{ secrets.TOKEN }}"')
})

test('preview resolves nested placeholders', () => {
  assert.strictEqual(previewOf('a: ${1:${2:x}}'), 'a: x')
})

test('snippets are offered at the start of a line, never after a key', () => {
  assert.ok(atLineStart(''))
  assert.ok(atLineStart('    '))
  assert.ok(atLineStart('  - '))
  assert.ok(!atLineStart('  app: '))
  assert.ok(!atLineStart('kind: '))
})
