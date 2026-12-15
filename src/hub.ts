// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import { Cli } from './lib/cli'
import { ManifestIndex } from './lib/index'
import { LiveIndex, MiabiState } from './lib/live'
import { PlanStore } from './lib/plan'

export interface Hub {
  cli: Cli
  state: MiabiState
  live: LiveIndex
  index: ManifestIndex
  plans: PlanStore
}
