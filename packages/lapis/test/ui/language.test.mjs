// @lith-internals
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, setLanguage, Theme, View } from '../../dist/index.js';
import * as bridge from '../../dist/bridge.js';
import { Document } from './dom-fixture.mjs';

test('each page keeps its own lang across root mounts and language switches', async t => {
  assert.equal(bridge.setLanguage, setLanguage);
  const mount = target => {
    const app = render(() => View({}), target);
    t.after(() => app.dispose());
  };
  const page = () => {
    const doc = new Document();
    doc.documentElement = doc.createElement('html');
    return doc;
  };
  const first = page(), later = page(), html = first.documentElement;
  html.setAttribute('lang', 'fr');
  const writes = [];
  for (const key of ['setAttribute', 'removeAttribute']) {
    const original = html[key].bind(html);
    html[key] = (name, ...args) => {
      if (name === 'lang') writes.push(args);
      return original(name, ...args);
    };
  }
  t.after(() => { setLanguage(''); Theme.setColorScheme('system'); });
  Theme.setColorScheme('dark');
  mount(first.body);
  assert.equal(html.getAttribute('data-lapis-color-scheme'), 'dark');
  setLanguage('');
  assert.deepEqual(writes, []);
  setLanguage('zh-Hant-HK');
  assert.equal(html.getAttribute('lang'), 'zh-Hant-HK');
  mount(later.body);
  mount(first.createElement('div'));
  assert.equal(later.documentElement.getAttribute('lang'), 'zh-Hant-HK');
  assert.equal(later.documentElement.getAttribute('data-lapis-color-scheme'), 'dark');
  setLanguage('ja');
  assert.equal(html.getAttribute('lang'), 'ja');
  assert.equal(later.documentElement.getAttribute('lang'), 'ja');
  setLanguage('');
  assert.equal(html.getAttribute('lang'), 'fr');
  assert.equal(later.documentElement.getAttribute('lang'), null);
  html.setAttribute('lang', '');
  setLanguage('ko');
  setLanguage('');
  assert.equal(html.getAttribute('lang'), '');
});
