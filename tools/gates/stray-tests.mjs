// A script in a test directory that is no `*.test.mjs` runs only when something names it. This finds the ones nothing names:
// they look like tests, and no gate has ever run them.
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { stripRustComments, stripTsComments } from './lex-strip.mjs';
import { tracked } from './tracked.mjs';

/** Scripts that a person starts, by what they are for. Each must exist, and must not be named by code. */
export const byHand = {
  'writes the expected data of a test': [
    'crates/lapis/tests/generate-image-fixtures.mjs',
    'crates/lith-intl/tests/gen-cases.mjs',
    'crates/lith-intl/tests/gen-hangul.mjs',
    'crates/lith-intl/tests/gen-hourless.mjs',
    'tests/wpt/webcrypto/generate-subtle.mjs',
  ],
  'shows what the compiler does with one program': [
    'packages/compiler/test/support/dev-run.mjs',
    'packages/compiler/test/support/dump-hir.mjs',
    'packages/compiler/test/support/intr-census.mjs',
  ],
  'measures': [
    'packages/lapis/test/bench/recycle-list-50k-native.mjs',
    'packages/lapis/test/bench/photo-grid-100k-native.mjs',
    'packages/lapis/test/bench/recycle-list-50k.mjs',
    'packages/web/test/size.mjs',
  ],
  'needs the sources that tools/corpus/corpus-fetch.mjs downloads': ['tests/ext/ecosystem/reference.mjs'],
  'runs a suite from elsewhere (tests/ext), by hand': ['tests/ext/taffy/run.sh', 'tests/ext/wpt-accname/run.mjs'],
  'needs a vite of its own (LAPIS_VITE)': [
    'packages/i18n/test/vite-build.mjs',
    'packages/lapis-compiler/test/vite-build.mjs',
  ],
  'needs a Mac': [
    'crates/lapis-host/tests/external_texture.sh',
    'packages/lapis-editor/test/web/browser.mjs',
    'packages/lapis-editor/test/web/verify.mjs',
    'tests/lapis-probe/darwin-host.sh',
    'tests/lapis-probe/darwin-text.sh',
  ],
  'needs Windows': [
    'tests/windows/dev-hot-run-watch.mjs',
    'tests/windows/dll-search-order.mjs',
    'tests/windows/win32-export.mjs',
    'tests/windows/winrt-clipboard.mjs',
  ],
};

const code = /\.(mjs|cjs|js|tsx?|jsonc?|sh|rs|toml|ya?ml|nix|gradle|java|html|swift|ps1|cmd)$/;
const name = f => f.slice(f.lastIndexOf('/') + 1);

/** Programs under fixtures/, golden/, trace/ and the TypeScript of tests/ are data: their tests list the directory. */
const script = f => !/(^|\/)(fixtures|golden|trace)\//.test(f) && !/\.test\.mjs$|\.d\.ts$/.test(f) &&
  (/(^|\/)tests?\/.*\.(mjs|js|sh)$/.test(f) || /^packages\/[^/]+\/test\/.*\.tsx?$/.test(f));

/** The scripts of `tree` that no code names. A comment, a document and the script itself do not count. */
export function strayTests(root, tree = tracked(root)) {
  const named = new Map(); // file name -> the scripts that have it
  const stray = new Set(tree.filter(script));
  for (const f of stray) {
    if (!named.has(name(f))) named.set(name(f), []);
    named.get(name(f)).push(f);
  }
  const refer = (from, path, dirs) => {
    const js = /\.js$/.test(path) ? [path, path.replace(/js$/, 'ts'), path.replace(/js$/, 'tsx')] : [path];
    for (const p of js) {
      const all = named.get(name(p));
      if (!all) continue;
      const near = posix.join(posix.dirname(from), p), tail = '/' + p.replace(/^(\.{0,2}\/)+/, '');
      if (p.startsWith('.') && tree.includes(near)) {
        if (near !== from) stray.delete(near);
        continue;
      }
      for (const f of all) {
        // A name that several scripts have says which one only with its directory, or beside the quoted name of that directory
        // (a test that copies it whole).
        if (f !== from && (f === near || (all.length === 1 || tail.indexOf("/", 1) > 0) && ("/" + f).endsWith(tail) ||
          dirs.has(posix.relative(posix.dirname(from), posix.dirname(f))) && f.endsWith(tail))) stray.delete(f);
      }
    }
  };
  for (const from of tree) {
    if (!code.test(from) || from === 'tools/gates/stray-tests.mjs' || !existsSync(join(root, from))) continue;
    let text = readFileSync(join(root, from), 'utf8');
    if (from.endsWith('.rs')) text = stripRustComments(text);
    else if (/\.(?:[cm]?js|tsx?|jsonc|gradle|java|swift)$/.test(from)) text = stripTsComments(text);
    else if (!from.endsWith('.json')) text = text.replace(/"[^"\n]*"|'[^'\n]*'|(?<!\S)#(?!!).*/g, token => token.startsWith('#') ? '' : token);
    // A token starts where no other one runs: long data lines take linear time.
    const quoted = new Set(Array.from(text.matchAll(/["'`]([\w.-]+)["'`]/g), m => m[1]));
    for (const [path] of text.matchAll(/(?<![\w.@/-])[\w.@/-]+\.(?:mjs|js|tsx?|sh)\b/g)) refer(from, path, quoted);
    // Only an unfiltered import of each entry from the same directory loads all its Node modules.
    const loader = /\breaddirSync\(\s*new URL\(["']([\w./-]+\/)["'],\s*import\.meta\.url\)\s*\)(?:\.sort\(\))?\.map\(\s*(\w+)\s*=>\s*import\(\s*new URL\(["']\1["']\s*\+\s*\2,\s*import\.meta\.url\)\.href\s*\)\s*\)/g;
    for (const [, dir] of text.matchAll(loader)) {
      const folder = posix.join(posix.dirname(from), dir).slice(0, -1);
      for (const f of stray) if (f !== from && posix.dirname(f) === folder && /\.(?:m?js|ts)$/.test(f)) stray.delete(f);
    }
    // `${name}.mjs` over a list of names
    for (const stem of quoted) if (stem.includes("-")) for (const end of [".mjs", ".js", ".sh"]) refer(from, stem + end, quoted);
  }
  return [...stray].sort();
}

/** Throws for a script that nothing runs, and for an entry of `hand` that is out of date. */
export function checkStrayTests(root, tree = tracked(root), hand = byHand) {
  const stray = new Set(strayTests(root, tree)), known = new Set(Object.values(hand).flat());
  const errors = [...stray].filter(f => !known.has(f)).map(f => f + ': nothing runs this script: make it a *.test.mjs, name it in one, or delete it');
  for (const f of known) if (!stray.has(f)) errors.push(f + ': listed as run by hand, but ' + (tree.includes(f) ? 'code names it' : 'it is gone'));
  if (errors.length) throw Error(errors.join('\n'));
}
