// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as assert from 'assert'
import { test } from 'node:test'
import { certificateExpiry } from '../lib/certificate'

const now = Date.parse('2026-12-24T12:00:00Z')

test('expiry is counted in days and flagged when close', () => {
  assert.deepStrictEqual(certificateExpiry('2027-03-24T12:00:00Z', now), { text: 'expires in 90d', soon: false })
  assert.deepStrictEqual(certificateExpiry('2026-12-30T12:00:00Z', now), { text: 'expires in 6d', soon: true })
  assert.deepStrictEqual(certificateExpiry('2026-12-24T18:00:00Z', now), { text: 'expires today', soon: true })
  assert.deepStrictEqual(certificateExpiry('2026-12-01T00:00:00Z', now), { text: 'expired 2026-12-01', soon: true })
})

test('a certificate not issued yet has no expiry', () => {
  assert.deepStrictEqual(certificateExpiry('0001-01-01T00:00:00Z', now), { text: '', soon: false })
  assert.deepStrictEqual(certificateExpiry(undefined, now), { text: '', soon: false })
})
