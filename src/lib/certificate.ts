// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

const DAY = 86_400_000
const SOON_DAYS = 14

// A certificate that was never issued carries Go's zero time, year 1.
export function certificateExpiry(iso: string | undefined, now = Date.now()): { text: string; soon: boolean } {
  const at = iso ? new Date(iso).getTime() : NaN
  if (!(at > 0)) {
    return { text: '', soon: false }
  }
  if (at <= now) {
    return { text: `expired ${new Date(at).toISOString().slice(0, 10)}`, soon: true }
  }
  const days = Math.floor((at - now) / DAY)
  return { text: days < 1 ? 'expires today' : `expires in ${days}d`, soon: days < SOON_DAYS }
}
