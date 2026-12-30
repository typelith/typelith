import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkCapabilityPlatforms, DOCUMENT } from '../gates/capability-platforms.mjs';

const root = resolve(import.meta.dirname, '../..');
const text = readFileSync(join(root, DOCUMENT), 'utf8');

/** What is wrong with the given packages of the repository after `change`, each with its manifest. The rows of the others are left out. */
function problems(names, change) {
  using work = mkdtempDisposableSync(join(tmpdir(), 'capabilities-'));
  for (const name of [...names, 'lapis-capability-types']) {
    const to = join(work.path, 'packages', name), manifest = JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8'));
    mkdirSync(to, { recursive: true });
    cpSync(join(root, 'packages', name, 'src'), join(to, 'src'), { recursive: true });
    if (names.includes(name)) change(manifest, to);
    writeFileSync(join(to, 'package.json'), JSON.stringify(manifest));
  }
  return checkCapabilityPlatforms(work.path, text).filter(p => names.some(name => p.includes(name)));
}
const publish = manifest => { delete manifest.private; };

test('the table says what the packages do', () => {
  assert.deepEqual(checkCapabilityPlatforms(root), []);
});

test('the table cannot drift: a cell, a row and a note', () => {
  const change = (from, to) => { assert.ok(text.includes(from), from); return checkCapabilityPlatforms(root, text.replace(from, to)); };
  assert.deepEqual(change('| nfc | yes | no |', '| nfc | yes | yes |'), [`${DOCUMENT}: nfc on Linux is "no", and the table says "yes"`]);
  assert.deepEqual(change('| app | partial |', '| app | yes |').map(p => p.replace(/^.*?: /, '')),
    ['app on Android is "partial", and the table says "yes"', 'a note on app Android, which the table does not call partial']);
  assert.deepEqual(change('| tray | none | yes |', '| tray | none | partial |'), [`${DOCUMENT}: nothing says what tray leaves out on Linux`]);
  assert.match(change(/\| tray \|.*\n/.exec(text)[0], '')[0], /has no row for tray/);
  assert.match(change('| tray |', '| nothing | no | no | no | no | no | no |\n| tray |')[0], /no package has the entry nothing/);
});

test('a public package works on Linux, macOS and Android', () => {
  assert.deepEqual(problems(['clipboard', 'biometrics'], publish), []);
  // iOS and Windows, which these two and location lack, are not asked for; an entry that is not exported is not published
  assert.deepEqual(problems(['location'], publish), [
    '@lapisui/location is not private, and location/background is not implemented on Android in full',
    '@lapisui/location is not private, and location/background is not implemented on macOS',
  ].sort((a, b) => a.includes('Android') ? -1 : 1));
  assert.deepEqual(problems(['location'], manifest => { publish(manifest); delete manifest.exports['./background']; }),
    [`${DOCUMENT}: no package has the entry location/background`, `${DOCUMENT}: a note on location/background Android, which the table does not call partial`]);
  assert.deepEqual(problems(['tray'], publish), ['@lapisui/tray is not private, and tray is not implemented on macOS']);
  // the platform has no such facility
  assert.deepEqual(problems(['passkeys'], publish), ['@lapisui/passkeys is not private, and passkeys is not implemented on macOS']);
});

test('a stub is found by what it does, not by the name of its file', () => {
  const linux = body => problems(['clipboard'], (manifest, dir) => { publish(manifest); manifest.imports['#host']['lith-linux'] = './src/host/other.ts'; writeFileSync(join(dir, 'src/host/other.ts'), 'import { PlatformError, unsupported } from "@lapisui/capability-types";\n' + body); });
  const missing = ['@lapisui/clipboard is not private, and clipboard is not implemented on Linux'], says = mark => `${DOCUMENT}: clipboard on Linux is "${mark}", and the table says "yes"`;
  assert.deepEqual(linux('export async function has() { throw new PlatformError("NOT_IMPLEMENTED"); }'), [says('no'), ...missing]);
  assert.deepEqual(linux('export { has } from "./unimplemented.js";\nexport const clear = async () => 1;'), [says('partial'), missing[0] + ' in full']);
  assert.deepEqual(linux('export const has = async (kind) => { if (kind) throw new PlatformError("NOT_IMPLEMENTED"); return true; };'), [says('partial'), missing[0] + ' in full']);
  assert.deepEqual(linux('const no = () => unsupported();\nexport const has = no;\nexport const canRead = () => false;'), [says('none')]);
});
