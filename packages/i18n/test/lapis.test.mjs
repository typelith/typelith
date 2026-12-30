import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { refresh as refreshRoots, View } from '../../lapis/dist/index.js';
import { renderTest } from '../../lapis/dist/testing.js';

// Observe the host at the call to refresh, before the deferred render can hide an ordering error.
let root;
const languages = () => root.log().filter(line => line.startsWith('language '));
const refreshes = [];
export function refresh() {
  refreshes.push(languages().at(-1));
  refreshRoots();
}

for (const order of ['catalog-first', 'entry-first']) {
  test(`the shared locale reaches Lapis before refresh (${order})`, async t => {
    // Each order gets a fresh singleton and its own generated catalog registration.
    const src = new URL('../src/', import.meta.url).href;
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (context.parentURL?.startsWith(src)) {
          if (specifier === '@lapisui/core') return { shortCircuit: true, url: import.meta.url };
          if (specifier === '@lapisui/core/bridge') return next('../../lapis/dist/bridge.js', context);
          if (specifier.startsWith('./') && specifier.endsWith('.js'))
            return next(specifier.slice(0, -3) + '.ts?' + order, context);
        }
        return next(specifier, context);
      },
    });
    t.after(() => hooks.deregister());
    const { i18n, I18n } = await import(src + 'index.ts?' + order);
    const { register } = await import(src + 'internal.ts?' + order);
    const entry = () => import(src + 'lapis.ts?' + order);
    let renders = 0;
    const mount = () => renderTest(() => { renders++; return View({}); });
    root = order === 'catalog-first' ? mount() : undefined;
    refreshes.length = 0;
    t.after(async () => {
      root?.dispose();
      const bridge = await import('../../lapis/dist/bridge.js');
      bridge.setLanguage?.('');
    });
    if (order === 'entry-first') await entry();
    else assert.deepEqual(languages(), []);
    register(['ja', 'en', 'zh-TW'], 1, [() => [], () => [], () => []]);
    if (order === 'catalog-first') {
      await i18n.setLocale('ja');
      assert.deepEqual(languages(), [], 'the plain entry leaves the host alone');
      assert.equal(renders, 1);
      await entry();
    } else root = mount();
    const expected = ['language ' + i18n.locale];
    assert.deepEqual(languages(), expected);
    await new I18n().setLocale('zh-TW');
    assert.deepEqual(languages(), expected);
    assert.deepEqual(refreshes, []);
    for (const tag of ['zh-TW', 'ja', 'en']) {
      await i18n.setLocale(tag.toLowerCase());
      expected.push('language ' + tag);
      assert.deepEqual(languages(), expected);
      assert.deepEqual(refreshes, expected.slice(1));
      assert.equal(renders, expected.length);
    }
    await i18n.setLocale('en');
    assert.deepEqual(languages(), expected);
    assert.equal(renders, expected.length);
  });
}
