// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0

import * as assert from 'assert'
import { test } from 'node:test'
import { flavourOf, globToRegExp, isManifest, schemaFlavour } from '../lib/manifest'

const doc = (text: string, languageId = 'yaml') => ({ languageId, getText: () => text })

test('detects a manifest by content, not by filename', () => {
  assert.ok(isManifest(doc('apiVersion: miabi.io/v1\nkind: Volume\n')))
  assert.ok(isManifest(doc('# a comment\napiVersion: "miabi.io/v1"\n')))
  assert.ok(isManifest(doc("apiVersion: 'miabi.io/v1' # trailing comment\n")))
})

test('leaves other YAML alone', () => {
  assert.ok(!isManifest(doc('apiVersion: apps/v1\nkind: Deployment\n')))
  assert.ok(!isManifest(doc('version: "3.9"\nservices:\n  web:\n')))
  assert.ok(!isManifest(doc('name: CI\non:\n  push:\n')))
})

test('a near-miss apiVersion is not a manifest', () => {
  assert.ok(!isManifest(doc('apiVersion: miabi.io/v1beta\nkind: Volume\n')))
  assert.ok(!isManifest(doc('apiVersion: miabi.io/v2\n')))
})

test('only YAML documents count', () => {
  assert.ok(!isManifest(doc('apiVersion: miabi.io/v1\n', 'plaintext')))
})

test('an installer config gets its own schema and no apply actions', () => {
  const text = 'apiVersion: install.miabi.io/v1\nkind: ControlPlane\n'
  assert.strictEqual(flavourOf(text), 'install')
  assert.ok(!isManifest(doc(text)))
})

test('a declaration past the head is ignored', () => {
  assert.strictEqual(flavourOf('#'.repeat(5000) + '\napiVersion: miabi.io/v1\n'), undefined)
})

test('manifestGlobs match like VS Code file globs', () => {
  const m = (glob: string, p: string) => globToRegExp(glob).test(p)
  assert.ok(m('**/*.miabi.yaml', '/repo/deploy/web.miabi.yaml'))
  assert.ok(m('**/miabi/*.yml', '/repo/miabi/web.yml'))
  assert.ok(!m('**/miabi/*.yml', '/repo/miabi/nested/web.yml'))
  assert.ok(m('**/deploy/**/*.{yaml,yml}', '/repo/deploy/a/b/web.yml'))
  assert.ok(!m('**/*.miabi.yaml', '/repo/web.miabi.yaml.bak'))
  assert.ok(!m('**/*.miabi.yaml', '/repo/webXmiabi.yaml'))
})

test('a glob never claims a file that declares another apiVersion', () => {
  const globs = ['**/*.miabi.yaml', '**/deploy/*.yaml']
  const k8s = 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n'
  assert.strictEqual(schemaFlavour(k8s, '/repo/deploy/web.yaml', globs), undefined)
  assert.strictEqual(schemaFlavour('apiVersion: v1\nkind: Service\n', '/repo/web.miabi.yaml', globs), undefined)
  assert.strictEqual(schemaFlavour('services:\n  web: {}\n', '/repo/compose.yaml', globs), undefined)
  assert.strictEqual(schemaFlavour('', '/repo/web.miabi.yaml', globs), 'manifest')
  assert.strictEqual(schemaFlavour('kind: Application\n', '/repo/deploy/web.yaml', globs), 'manifest')
  assert.strictEqual(schemaFlavour(undefined, '/repo/web.miabi.yaml', globs), 'manifest')
  assert.strictEqual(schemaFlavour('apiVersion: miabi.io/v1\nkind: Pipeline\n', '/repo/x.yaml', globs), 'pipeline')
  assert.strictEqual(schemaFlavour('apiVersion: install.miabi.io/v1\n', '/repo/deploy/i.yaml', globs), 'install')
})
