// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'fs'
import type * as vscode from 'vscode'

export function headOnDisk(uri: vscode.Uri): string | undefined {
  if (uri.scheme !== 'file') {
    return undefined
  }
  try {
    return readFileSync(uri.fsPath, 'utf8').slice(0, 4096)
  } catch {
    return undefined
  }
}
