// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

export interface Run {
  code: number
  stdout: string
  stderr: string
}

export interface Runner {
  run(args: string[], opts?: { cwd?: string }): Promise<Run>
  json<T>(args: string[]): Promise<T>
  version(): Promise<string | undefined>
}

export class CliMissingError extends Error {
  constructor(readonly binary: string) {
    super(`${binary} not found on PATH`)
  }
}

export function cleanError(res: Run): string {
  const msg = (res.stderr || res.stdout).trim()
  return msg || `miabi exited with code ${res.code}`
}

// The web build has no process to spawn; reporting no version keeps every live feature off.
export const NO_CLI: Runner = {
  run: () => Promise.reject(new CliMissingError('miabi')),
  json: () => Promise.reject(new CliMissingError('miabi')),
  version: () => Promise.resolve(undefined),
}
