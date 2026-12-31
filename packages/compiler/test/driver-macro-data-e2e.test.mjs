// A macro may read any file of its package when it runs. So a data file that changes reaches every module that uses a macro, and what finalize
// writes, without a new macro program; the modules without macros are kept.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { madeAnew } from './support/hir-cache.mjs';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';

test('a data file of one of two macro packages that changes reaches the program, and only modules with macros are compiled again', { timeout: 600000 }, () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-macro-data-'));
  const app = realpathSync(tmp.path), cache = join(app, 'cache');
  const write = (name, text) => { mkdirSync(dirname(join(app, name)), { recursive: true }); writeFileSync(join(app, name), text); };
  for (const name of ['one', 'two']) {
    const at = `node_modules/${name}/`;
    write(at + 'package.json', JSON.stringify({ name, type: 'module', exports: './index.ts' }));
    write(at + 'index.ts', 'export { value } from "./macro.js" with { type: "macro" };\nexport { registered } from "./table.js";\n');
    write(at + 'table.ts', 'let text = "";\nexport function register(t: string): void { text = t; }\nexport function registered(): string { return text; }\n');
    write(at + 'macro.ts', `import { readFileSync } from "lith:fs";
import { TY_STRING, TY_VOID, defineFinalize, defineMacro, makeDefKey, makeModuleKey } from "@typelith/compiler/macro-sdk";
const data = (dir: string): string => readFileSync(dir + "/data/value.txt", "utf8");
export const value = defineMacro<() => string>(ctx => { ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), data(ctx.packageDir))); });
export const finalize = defineFinalize(({ editor: e, packageDir }) => {
  const text = e.litStr(e.internPrimitiveType(TY_STRING), "table " + data(packageDir));
  e.appendModuleStmt(e.exprStmt(e.callDef(makeDefKey(makeModuleKey("${name}", "table.ts"), "register"), [text], [], e.internPrimitiveType(TY_VOID))));
});
`);
    write(at + 'data/value.txt', name + ' 1');
    write(`${name}.ts`, `import { value } from "${name}";\nexport const ${name} = (): string => value();\n`);
  }
  write('package.json', '{"name":"app","type":"module"}');
  write('tsconfig.json', JSON.stringify({ extends: createNodeCliHost().baseTsconfig, compilerOptions: { moduleResolution: 'bundler' }, files: ['main.ts'] }));
  write('both.ts', 'import { value as a } from "one";\nimport { value as b } from "two";\nexport const both = (): string => a() + " and " + b();\n');
  write('plain.ts', 'import { one } from "./one.js";\nexport const plain = (): string => one();\n');
  write('main.ts', `import { one } from "./one.js";
import { two } from "./two.js";
import { both } from "./both.js";
import { plain } from "./plain.js";
import { registered as first } from "one";
import { registered as second } from "two";
console.log([one(), two(), both(), plain(), first(), second()].join(", "));
`);
  /** The modules that a build made anew and how its macro program came in; the program has to say `one` and `two`. */
  const build = (profile, one, two) => {
    let macros;
    const made = madeAnew(cache, () => {
      const done = spawnSync(nativeLith(), ['build', '--project', join(app, 'tsconfig.json'), profile, '-o', join(app, 'out'), '--cache-dir', cache, '--jobs', '4'],
        { encoding: 'utf8', env: { ...process.env, LITH_TIMING: '1' }, maxBuffer: 16 << 20 });
      assert.equal(done.status, 0, done.stderr);
      macros = [...done.stderr.matchAll(/^macro timing \((cold|warm)\)/gm)].map(m => m[1]);
    });
    assert.equal(spawnSync(join(app, 'out'), { encoding: 'utf8' }).stdout, `${one}, ${two}, ${one} and ${two}, ${one}, table ${one}, table ${two}\n`);
    return { made, macros };
  };
  mkdirSync(join(cache, 'lith-tier0/v3/cur/hir'), { recursive: true, mode: 0o700 });
  // Both packages are in one macro program, whose identity is in the keys of all modules that use it
  const users = ['app:both.ts', 'app:one.ts', 'app:two.ts', 'one:index.ts', 'two:index.ts'];
  for (const profile of ['--dev', '--release']) {
    write('node_modules/one/data/value.txt', 'one 1');
    build(profile, 'one 1', 'two 1');
    assert.deepEqual(build(profile, 'one 1', 'two 1'), { made: [], macros: ['warm'] }, 'nothing changed');
    write('node_modules/one/data/value.txt', 'one 2');
    assert.deepEqual(build(profile, 'one 2', 'two 1'), { made: users, macros: ['warm'] }, 'the file of one');
  }
});
