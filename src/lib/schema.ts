// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode'
import { Flavour, schemaFlavour } from './manifest'

const SCHEME = 'miabi-schema'

const FILES: Record<Flavour, string> = {
  manifest: 'miabi.io-v1.schema.json',
  install: 'install.miabi.io-v1.schema.json',
  pipeline: 'pipeline.miabi.io-v1.schema.json',
}

interface YamlApi {
  registerContributor(
    scheme: string,
    requestSchema: (resource: string) => string | undefined,
    requestSchemaContent: (uri: string) => Promise<string> | string,
  ): boolean
}

// Reads the start of a file that is not open; the web build has no synchronous file access, so it passes none.
export type ReadHead = (uri: vscode.Uri) => string | undefined

// The YAML extension asks per document, so content detection covers manifests at any path.
export async function registerSchemas(ctx: vscode.ExtensionContext, readHead?: ReadHead): Promise<void> {
  const ext = vscode.extensions.getExtension<YamlApi>('redhat.vscode-yaml')
  if (!ext) {
    return
  }
  const api = ext.isActive ? ext.exports : await ext.activate()
  if (typeof api?.registerContributor !== 'function') {
    return
  }
  const contents = new Map<string, Promise<string>>()
  api.registerContributor(
    SCHEME,
    (resource) => {
      const flavour = flavourFor(resource, readHead)
      return flavour ? `${SCHEME}://schemas/${FILES[flavour]}` : undefined
    },
    (uri) => {
      const file = vscode.Uri.parse(uri).path.replace(/^\//, '')
      if (!Object.values(FILES).includes(file)) {
        return Promise.reject(new Error(`unknown Miabi schema ${uri}`))
      }
      let content = contents.get(file)
      if (!content) {
        content = Promise.resolve(vscode.workspace.fs.readFile(vscode.Uri.joinPath(ctx.extensionUri, 'schemas', file))).then((b) =>
          withoutRootDescription(new TextDecoder().decode(b)),
        )
        contents.set(file, content)
      }
      return content
    },
  )
}

// The YAML extension prints the root description in a lens above every document; the title alone is enough there.
export function withoutRootDescription(json: string): string {
  const schema = JSON.parse(json) as Record<string, unknown>
  delete schema.description
  return JSON.stringify(schema)
}

function flavourFor(resource: string, readHead?: ReadHead): Flavour | undefined {
  const uri = vscode.Uri.parse(resource)
  const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString())
  const globs = vscode.workspace.getConfiguration('miabi').get<string[]>('manifestGlobs') ?? []
  return schemaFlavour(doc ? doc.getText() : readHead?.(uri), uri.path, globs)
}
