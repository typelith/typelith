// N15: the real archive supplies lith:native:lapis; no checked-in declaration or fake manifest.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rustTriple } from '../../../packages/compiler/src/driver/project/prefix.ts';
import { archiveManifest } from '../../../packages/compiler/src/driver/toolchain/archive.ts';
import { appDeclarations, appModulesOf } from '../../../packages/compiler/src/driver/project/app-modules.ts';

it('derives lith:native:lapis declarations from the built archive', () => {
  const triple = rustTriple(process.platform, process.arch);
  const prefix = process.env.LITH_HOME ?? join(import.meta.dirname, '../../../out/toolchain', triple);
  const liblith = process.env.LITH_LIBLITH_A ?? join(prefix, 'lib/lith', triple, 'shards/runtime-lapis.a');
  const rows = archiveManifest(readFileSync(liblith), liblith);
  const app = appModulesOf(rows).find(m => m.specifier === 'lith:native:lapis');
  assert.ok(app, 'the archive must contain the Lapis module');
  const declarations = appDeclarations(app);
  assert.match(declarations, /declare module "lith:native:lapis"/);
  assert.match(declarations, /export class LapisCompositor/);
  assert.match(declarations, /export function createLapisHost\(\): LapisCompositor;/);
  assert.match(declarations, /static wireVersion\(\): number;/);
  assert.match(declarations, /static version\(\): number;/);
  assert.doesNotMatch(declarations, /setVfs|assetsDevWatch/);
  assert.match(declarations, /pollImage\(key: string, uri: string\): number;/);
  assert.match(declarations, /submitBlobImage\(key: string, bytes: \(ArrayBuffer \| Uint8Array\)\): number;/);
});
