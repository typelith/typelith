// F6: run the edited source and existing filters suite without stale dist artifacts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, nextResolve) {
    try { return nextResolve(specifier, context); }
    catch (error) {
      if (error.code === 'ERR_MODULE_NOT_FOUND' && /^\.{1,2}\//.test(specifier) && specifier.endsWith('.js')) {
        return nextResolve(specifier.replace('/dist/', '/src/').slice(0, -3) + '.ts', context);
      }
      throw error;
    }
  },
});
const { applyFilters } = await import('../../src/text-input/filter-engine.ts');

test('F6 filters preserve graphemes and the missing-Segmenter fallback', () => {
  const filters = [{ kind: 'maxLength', value: 1 }];
  const insert = text => applyFilters(filters, '', 0, 0, text);
  assert.equal(insert('a\u0301'), null);
  const original = Object.getOwnPropertyDescriptor(Intl, 'Segmenter');
  try {
    Object.defineProperty(Intl, 'Segmenter', { ...original, value: undefined });
    assert.deepEqual(insert('a\u0301'), { start: 0, end: 0, text: 'a', caret: 1 });
    assert.equal(insert('😀'), null);
  } finally { Object.defineProperty(Intl, 'Segmenter', original); }
});

// Run the existing filter suite against the same source loader.
await import('../ui/text-input-filters.test.mjs');


test('F6 filters retain the fallback when Intl itself is absent or null', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Intl');
  try {
    for (const value of [undefined, null]) {
      Object.defineProperty(globalThis, 'Intl', { ...original, value });
      assert.deepEqual(applyFilters([{ kind: 'maxLength', value: 1 }], '', 0, 0, 'ab'),
        { start: 0, end: 0, text: 'a', caret: 1 });
    }
  } finally { Object.defineProperty(globalThis, 'Intl', original); }
});
