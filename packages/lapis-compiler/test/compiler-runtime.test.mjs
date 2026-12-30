import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext, transform } from '../dist/lapis-compiler/src/transform.js';
import { macro } from '../dist/lapis-compiler/src/lith-macro.js';

test('generated collections import only the registration entry', () => {
  const context = createContext();
  context.styleOf('p-2');
  const code = context.webModule();
  assert.match(code, /from "@lapisui\/core\/compiler-runtime"/);
  assert.doesNotMatch(code, /lapis\/(web|native|host)\b/);
});

test('source cannot import or re-export compiler registrations', () => {
  for (const text of [
    'import "@lapisui/core/compiler-runtime"',
    'import type {StyleLookup} from "@lapisui/core/compiler-runtime"',
    'export * from "@lapisui/core/compiler-runtime"',
    'const module = import("@lapisui/core/compiler-runtime")',
  ]) assert.throws(() => transform({file:'source.ts', text}), /reserved for compiler-generated/);
  const errors = [];
  macro({importIndex:0, reader:{getImport:()=>({moduleKey:'@lapisui/core:src/compiler-runtime.ts'})},
    reportError:(_, message)=>errors.push(message)});
  assert.deepEqual(errors, ['@lapisui/core/compiler-runtime is reserved for compiler-generated collections']);
});
