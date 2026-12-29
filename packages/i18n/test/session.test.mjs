import assert from 'node:assert/strict';
import { test } from 'node:test';
import { I18n, i18n, MessageDescriptor, register, translate } from '../src/runtime.ts';
import { PoIndexCache, PoError, entryKey } from '../src/po.ts';

test('sessions have independent locales and share lazy catalogs, including a nonzero source index', async () => {
  const loads = [];
  const session = new I18n();
  const changes = [];
  session.onLocaleChange = () => changes.push(session.locale);
  register(['fr', 'en', 'de'], 1, [
    () => { loads.push('fr'); return [(s) => 'Salut ' + s[0]]; },
    () => { loads.push('en'); return [(s) => 'Hello ' + s[0]]; },
    () => { throw new Error('load failed'); },
  ]);
  const d = new MessageDescriptor(0, ['Ann'], [], ['name'], []);
  assert.deepEqual(loads, ['en']);
  assert.equal(session.locale, 'en');
  await session.setLocale('FR');
  await session.setLocale('fr');
  assert.equal(session.translate(d, { name: 'Ada' }), 'Salut Ada');
  assert.equal(translate(d), 'Hello Ann');
  await assert.rejects(session.setLocale('es'), RangeError);
  await assert.rejects(session.setLocale('de'), /load failed/);
  assert.equal(session.locale, 'fr');
  await i18n.setLocale('fr');
  assert.equal(translate(d), 'Salut Ann');
  await session.setLocale('en');
  assert.equal(i18n.locale, 'fr');
  assert.deepEqual(changes, ['fr', 'en']);
  assert.deepEqual(loads, ['en', 'fr']);
});

test('PO indexes reuse unchanged content and reject malformed replacements without serving stale data', () => {
  const cache = new PoIndexCache();
  const text = 'msgid "Hi"\nmsgstr "Salut"';
  const first = cache.read('fr.po', text);
  assert.equal(cache.read('fr.po', text), first);
  assert.notEqual(cache.read('other.po', text), first);
  const changed = cache.read('fr.po', text.replace('Salut', 'Hello'));
  assert.equal(changed.get(entryKey(undefined, 'Hi')).str, 'Hello');
  for (const line of ['msgid_plural "Files"', 'msgstr[0] "File"', '#~ msgstr[1] "Files"']) {
    assert.throws(() => cache.read('fr.po', text + '\n' + line),
      (e) => e instanceof PoError && e.line === 3 && e.message.includes('ICU plural'));
  }
});
