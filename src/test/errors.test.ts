// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as assert from 'assert'
import { test } from 'node:test'
import { missingScope } from '../lib/run'

test('reads the scope from the CLI error', () => {
  assert.strictEqual(
    missingScope('Error: this token lacks the "write" scope required for this action. Log in again with it'),
    'write',
  )
  assert.strictEqual(missingScope('this token lacks the "registry_delete" scope required'), 'registry_delete')
})

test('reads the scope from an older CLI that prints the server message', () => {
  assert.strictEqual(missingScope('Error: API key missing required scope: admin'), 'admin')
})

test('ignores other refusals', () => {
  assert.strictEqual(missingScope('Error: forbidden: you are not a member of this workspace'), undefined)
  assert.strictEqual(missingScope(''), undefined)
})
