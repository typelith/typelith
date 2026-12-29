// transform is now typed. A removed option is rejected by TS at the call site.
import assert from 'node:assert/strict';
import { diagnostics } from './jsx.mjs';

export function assertTargetRejected() {
  const source = `import { transform } from '../dist/lapis-compiler/src/transform.js';
transform({file: 'x.tsx', text: '', options: {target: 'web'}});`;
  const errors = diagnostics(new URL('../target.ts', import.meta.url), source);
  assert.deepEqual(errors.map(d => [d.code, d.pos]), [[2353, source.indexOf('target:')]]);
  assert.match(errors[0].text, /'target' does not exist in type 'MacroOptions'/);
}
