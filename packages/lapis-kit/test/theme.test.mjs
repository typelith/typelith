// An application that is not installed: its package.json names the packages by directory and it has no node_modules, as the ones in this
// repository. Its theme extends the preset all the same; without the preset the sizes of the components are an error of the build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import lapis from '@lapisui/compiler/vite';
import { buildProgram, runProgram } from '../../compiler/test/support/build-program.mjs';

const packages = resolve(import.meta.dirname, '../..'), at = path => join(packages, path);
const environment = { ...process.env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference' };
function application(t, theme) {
  const dir = mkdtempSync(join(tmpdir(), 'lapis-kit-theme-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, text) => writeFileSync(join(dir, name), typeof text === 'string' ? text : JSON.stringify(text));
  write('package.json', { name: 'local', private: true, type: 'module', lith: { macros: { '@lapisui/compiler': {} } },
    dependencies: Object.fromEntries([['@lapisui/core', 'lapis'], ['@lapisui/kit', 'lapis-kit'], ['@lapisui/primitives', 'lapis-primitives'], ['@lapisui/compiler', 'lapis-compiler']]
      .map(([name, path]) => [name, 'file:' + at(path)])) });
  write('tsconfig.json', { extends: at('tsconfig/tsconfig.json'), files: ['main.tsx'], compilerOptions: {
    moduleDetection: 'force', module: 'NodeNext', customConditions: ['typelith', 'lith'], jsx: 'react-jsx', jsxImportSource: '@lapisui/core',
    paths: Object.fromEntries(Object.entries({
      "@lapisui/core": 'lapis/src/index.ts', '@lapisui/core/signals': 'lapis/src/signals/index.ts', '@lapisui/core/bridge': 'lapis/src/bridge.ts', '@lapisui/core/jsx-runtime': 'lapis/src/jsx-runtime.ts',
      '@lapisui/core/native': 'lapis/src/native.ts', '@lapisui/compiler/style': 'lapis-compiler/src/style.ts',
      '@lapisui/primitives': 'lapis-primitives/src/components/index.ts', '@lapisui/kit': 'lapis-kit/src/index.ts',
    }).map(([name, path]) => [name, [at(path)]])),
  } });
  write('lith.theme.ts', theme);
  write('main.tsx', `import { Button } from '@lapisui/kit';
import { nativeNode } from '@lapisui/core/native';
import { nodeH, renderNativeTest } from '${at('lapis/src/host/testing/probe.js')}';
let button = 0;
const app = renderNativeTest(() => <Button ref={(n: Parameters<typeof nativeNode>[0]) => { button = nativeNode(n); }}>Save</Button>, { width: 200, height: 100 });
app.frame();
console.log('height', nodeH(button));
app.stop();
`);
  return dir;
}
const build = dir => buildProgram(['--dev', '--jobs', '4', '--project', join(dir, 'tsconfig.json'), '-o', join(dir, 'app')], { cwd: dir });
const styles = dir => {
  const plugin = lapis({ include: [] });
  plugin.configResolved({ root: dir, command: 'build' });
  plugin.buildStart.call({});
  return plugin.load(plugin.resolveId('virtual:lapisui/styles.css'));
};
const missing = /unknown or unsupported Tailwind class '[a-z-]*' \(the theme has no spacing '(control-(sm|md|lg)|hit-min)': add it to lith\.theme\.ts or, for the components of @lapisui\/kit, write extends: \["@lapisui\/kit\/theme"\] there\)/;

test('a theme extends the preset of a package that package.json names by directory', t => {
  const dir = application(t, `export default { extends: ['@lapisui/kit/theme'], spacing: { 'control-md': 50 } };\n`);
  assert.match(styles(dir), /height:var\(--spacing-control-md, 50px\)/);
  build(dir);
  assert.equal(runProgram(join(dir, 'app'), [], { cwd: dir, timeout: 30000, env: environment }).trim(), 'height 50');
});
test('a theme without the sizes of the components stops the build, on the Web and native, with what to write', t => {
  const dir = application(t, 'export default { colors: {} };\n');
  assert.throws(() => styles(dir), missing);
  assert.throws(() => build(dir), missing);
});
