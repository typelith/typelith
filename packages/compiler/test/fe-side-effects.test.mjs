import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ModuleKeys, sideEffectMatch } from '../src/fe/spec/module-keys.ts';

function keys(packages) {
  const files = new Map(Object.entries(packages).map(([file, sideEffects]) => [file, JSON.stringify({ name: 'pkg', sideEffects })]));
  return new ModuleKeys({ platformFiles: new Map() }, { readFileUtf8: p => files.get(p), readFileBytes: () => undefined, realpath: p => p, fileExists: () => true, directoryExists: () => true });
}
it('sideEffects false and nearest-package boundaries', () => {
  const k = keys({ '/pkg/package.json': false, '/pkg/nested/package.json': true });
  assert.equal(k.noSideEffects('/pkg/src/index.ts'), true);
  assert.equal(k.noSideEffects('/pkg/nested/index.ts'), false);
  assert.equal(k.noSideEffects('/other/index.ts'), false);
});
it('sideEffects lists match package-relative paths, stars and slashless basenames', () => {
  const k = keys({ '/pkg/package.json': ['./src/register.ts', '*.css', './polyfills/**'] });
  for (const file of ['src/register.ts', 'theme.css', 'src/theme.css', 'polyfills/a/b.ts']) assert.equal(k.noSideEffects('/pkg/' + file), false, file);
  for (const file of ['src/main.ts', 'src/registerXts', 'other/polyfills/a.ts']) assert.equal(k.noSideEffects('/pkg/' + file), true, file);
  assert.equal(sideEffectMatch('src/a.ts', './src/?.ts'), true);
  assert.equal(sideEffectMatch('src/deep/a.ts', './src/*.ts'), false);
});
it('invalid sideEffects conservatively retains module initialization', () => {
  assert.equal(keys({ '/pkg/package.json': ['*.ts', 1] }).noSideEffects('/pkg/index.ts'), false);
});
it('sideEffects braces are read; syntax it cannot read keeps the module', () => {
  assert.equal(sideEffectMatch('src/register.ts', './src/{polyfill,register}.ts'), true);
  assert.equal(sideEffectMatch('a/b/theme.css', '**/*.{css,ts}'), true);
  assert.equal(sideEffectMatch('src/other.ts', './src/{polyfill,register}.ts'), false);
  for (const unread of ['src/[ab].ts', '!src/a.ts', 'src/@(a|b).ts', 'src/{1..3}.ts', 'src/{a.ts']) assert.equal(sideEffectMatch('src/zz.ts', unread), true, unread);
});
