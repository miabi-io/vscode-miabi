// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import { spawn } from 'child_process'
import * as os from 'os'
import * as path from 'path'
import * as vscode from 'vscode'

export interface Run {
  code: number
  stdout: string
  stderr: string
}

export class CliMissingError extends Error {
  constructor(readonly binary: string) {
    super(`${binary} not found on PATH`)
  }
}

// The CLI owns authentication and contexts, so the extension never stores a token.
export class Cli {
  private cachedVersion: string | undefined

  get binary(): string {
    return vscode.workspace.getConfiguration('miabi').get<string>('cliPath') || 'miabi'
  }

  run(args: string[], opts: { cwd?: string; token?: vscode.CancellationToken } = {}): Promise<Run> {
    let stdout = ''
    let stderr = ''
    return this.spawn(
      args,
      (chunk) => (stdout += chunk),
      (chunk) => (stderr += chunk),
      opts,
    ).then((code) => ({ code, stdout, stderr }))
  }

  // Resolves -1 when cancelled; check the token to tell a cancel from a failure.
  stream(
    args: string[],
    onData: (chunk: string) => void,
    opts: { cwd?: string; token?: vscode.CancellationToken } = {},
  ): Promise<number> {
    return this.spawn(args, onData, onData, opts)
  }

  async json<T>(args: string[], opts: { cwd?: string } = {}): Promise<T> {
    const res = await this.run([...args, '--output', 'json'], opts)
    if (res.code !== 0) {
      throw new Error(cleanError(res))
    }
    return JSON.parse(res.stdout) as T
  }

  async version(): Promise<string | undefined> {
    if (this.cachedVersion !== undefined) {
      return this.cachedVersion || undefined
    }
    try {
      const res = await this.run(['--version'])
      this.cachedVersion = res.code === 0 ? res.stdout.trim() : ''
    } catch {
      this.cachedVersion = ''
    }
    return this.cachedVersion || undefined
  }

  forget(): void {
    this.cachedVersion = undefined
  }

  private spawn(
    args: string[],
    onOut: (chunk: string) => void,
    onErr: (chunk: string) => void,
    opts: { cwd?: string; token?: vscode.CancellationToken },
  ): Promise<number> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.binary, args, { cwd: opts.cwd, shell: false })
      const cancel = opts.token?.onCancellationRequested(() => child.kill())
      // Decoding per stream keeps a multi-byte character split across chunks intact.
      child.stdout.setEncoding('utf8').on('data', onOut)
      child.stderr.setEncoding('utf8').on('data', onErr)
      child.on('error', (err: NodeJS.ErrnoException) => {
        cancel?.dispose()
        reject(err.code === 'ENOENT' ? new CliMissingError(this.binary) : err)
      })
      child.on('close', (code) => {
        cancel?.dispose()
        resolve(code ?? -1)
      })
    })
  }
}

// Mirrors the CLI's config.Path, so the extension can notice a switch made in a terminal.
export function cliConfigPath(): string {
  return process.env.MIABI_CONFIG || path.join(os.homedir(), '.miabi', 'config.yaml')
}

export function cleanError(res: Run): string {
  const msg = (res.stderr || res.stdout).trim()
  return msg || `miabi exited with code ${res.code}`
}

// Manifest editing works without the CLI, so a missing binary is a prompt, not an activation failure.
export async function requireCli(cli: Cli): Promise<boolean> {
  if (await cli.version()) {
    return true
  }
  const install = 'Install the CLI'
  const setPath = 'Set path…'
  const choice = await vscode.window.showWarningMessage(
    `The \`${cli.binary}\` CLI was not found. Miabi uses it for every action that talks to your panel.`,
    install,
    setPath,
  )
  if (choice === install) {
    void vscode.env.openExternal(vscode.Uri.parse('https://docs.miabi.io/docs/cicd/cli#install'))
  } else if (choice === setPath) {
    void vscode.commands.executeCommand('workbench.action.openSettings', 'miabi.cliPath')
  }
  return false
}
