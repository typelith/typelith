// `lith watch --run` watches the project files macros read. Editing one (an i18n catalog, a theme)
// re-expands the macro call sites that read it: the new text reaches the running program by a hot patch (or a
// [hot-restart] carrying the new text), without restarting lith watch.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { buildProgram } from './support/build-program.mjs';
import { factoryArchive } from './support/factory-archive.mjs';
import { stopGroup, stopping } from './support/process-group.mjs';
import { COLD_START_MS } from './support/watch-process.mjs';
import { runCli } from '../src/driver/cli.ts';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';

// The first program with a macro in an empty cache takes minutes on a loaded machine: std, and what every macro program is linked with.
// It is built before the tests, under the limit of a build, so that their waits are for the watch and its edits. Each program here has
// macros and modules of its own. The recovery tests start from a copy each, because what a cache gives back is their subject.
const prepared = mkdtempSync(join(tmpdir(), 'lith-macro-watch-prepared-')), cache = mkdtempSync(join(tmpdir(), 'lith-macro-watch-cache-'));
after(() => { for (const dir of [prepared, cache]) rmSync(dir, { recursive: true, force: true }); });
before(() => {
  const app = mkdtempSync(join(tmpdir(), 'lith-macro-first-')), pkg = join(app, 'node_modules', 'first-macro');
  try {
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'first-macro', type: 'module', exports: { './api': './api.ts' } }));
    writeFileSync(join(pkg, 'api.ts'), 'export { greeting } from "./macro.js" with { type: "macro" };\n');
  writeFileSync(join(pkg, 'macro.ts'), `import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void { ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), (ctx.project.readText("none") ?? "first").trim())); }
`);
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'first-app', type: 'module', dependencies: { 'first-macro': '0.0.0' } }));
    writeFileSync(join(app, 'main.ts'), 'import { greeting } from "first-macro/api";\nsetInterval(() => { console.error("text=" + greeting()); }, 10);\n');
    buildProgram([join(app, 'main.ts'), '--jobs', '2', '--cache-dir', prepared, '-o', join(app, 'app')], { cwd: app, env: { ...process.env, LITH_LIBLITH_A: factoryArchive() } });
    cpSync(prepared, cache, { recursive: true });
  } finally { rmSync(app, { recursive: true, force: true }); }
});

async function waitForMatch(getter, regex, timeoutMs = 60000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (regex.test(getter())) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timeout waiting for ${regex}; output was:\n${getter()}`);
}

test('lith watch: editing a project file a macro read re-expands its call sites without restarting watch', { timeout: COLD_START_MS + 170000 }, async (t) => {
  const REAL_LIBLITH = factoryArchive();
  const root = mkdtempSync(join(tmpdir(), 'lith-macro-watch-'));
  try {
    const app = join(root, 'app');
    const pkg = join(app, 'node_modules', 'greet-macro');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({
      name: 'greet-macro',
      type: 'module',
      exports: { './api': './api.ts' },
    }));
    writeFileSync(join(pkg, 'api.ts'), 'export { greeting } from "./macro.js" with { type: "macro" };\n');
    writeFileSync(join(pkg, 'macro.ts'), `
import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void {
  const text = ctx.project.readText((ctx.options as { file: string }).file) ?? "(none)";
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), text.trim()));
}
`);
    writeFileSync(join(app, 'package.json'), JSON.stringify({
      name: 'greet-app',
      type: 'module',
      dependencies: { 'greet-macro': '0.0.0' },
      lith: { macros: { 'greet-macro': { file: 'locales/fr.po' } } },
    }));
    mkdirSync(join(app, 'locales'));
    const catalog = join(app, 'locales', 'fr.po');
    writeFileSync(catalog, 'bonjour\n');
    const main = join(app, 'main.ts');
    writeFileSync(main, `import { greeting } from "greet-macro/api";
setInterval(() => { console.error("text=" + greeting()); }, 10);
`);

    const child = spawn(nativeLith(), ['watch', '--run', main, '--jobs', '2', '--cache-dir', cache], {
      env: { ...process.env, LITH_LIBLITH_A: REAL_LIBLITH }, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    });
    let stderr = '';
    child.stderr.on('data', (b) => { stderr += b; });
    child.stdout.on('data', (b) => { stderr += b; });
    {
      await using _watch = stopping(child);
      await waitForMatch(() => stderr, /text=bonjour/, COLD_START_MS);
      await waitForMatch(() => stderr, /\[hot-ready\]/);
      writeFileSync(catalog, 'salut\n');
      await waitForMatch(() => stderr, /text=salut/);
      assert.equal(child.exitCode, null, 'lith watch itself keeps running');
      // and once more: the second edit hits the same machinery
      writeFileSync(catalog, 'coucou\n');
      await waitForMatch(() => stderr, /text=coucou/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('lith watch: the edit that first imports a macro loads it; before that a broken macro does not matter', { timeout: COLD_START_MS * 2 + 170000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'lith-macro-lazy-'));
  try {
    const app = join(root, 'app');
    const pkg = join(app, 'node_modules', 'greet-macro');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({
      name: 'greet-macro', type: 'module', exports: { './api': './api.ts' },
    }));
    writeFileSync(join(pkg, 'api.ts'), 'export { greeting } from "./macro.js" with { type: "macro" };\n');
    const broken = 'import { defineMacro } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<() => string>(expand); function expand(ctx: number): void { const wrong: string = ctx; }\n';
    writeFileSync(join(pkg, 'macro.ts'), broken);
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'greet-app', type: 'module', dependencies: { 'greet-macro': '0.0.0' } }));
    const main = join(app, 'main.ts');
    writeFileSync(main, 'setInterval(() => { console.error("text=none"); }, 10);\n');

    const child = spawn(nativeLith(), ['watch', '--run', main, '--jobs', '2', '--cache-dir', cache], {
      env: { ...process.env, LITH_LIBLITH_A: factoryArchive(), LITH_TIMING: '1' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    });
    let stderr = '';
    child.stderr.on('data', (b) => { stderr += b; });
    child.stdout.on('data', (b) => { stderr += b; });
    {
      await using _watch = stopping(child);
      await waitForMatch(() => stderr, /text=none/, COLD_START_MS);
      await waitForMatch(() => stderr, /\[hot-ready\]/);
      assert.doesNotMatch(stderr, /macro timing/);
      writeFileSync(main, 'import { greeting } from "greet-macro/api";\nsetInterval(() => { console.error("text=" + greeting()); }, 10);\n');
      await waitForMatch(() => stderr, /the macros did not build/, COLD_START_MS);
      writeFileSync(join(pkg, 'macro.ts'), `
import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void {
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), "loaded"));
}
`);
      await waitForMatch(() => stderr, /text=loaded/, COLD_START_MS);
      assert.equal(child.exitCode, null, 'lith watch itself keeps running');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The report comes before the directories of the macro are watched: a save at that moment has no event. The host is in this process, so
// that the save is always there. It loads no macro program, and the second text does not build either: that it is read is what counts.
test('lith watch: a macro that is saved while its failure is reported is built again', { timeout: COLD_START_MS + 170000 }, async (t) => {
  const app = mkdtempSync(join(tmpdir(), 'lith-macro-saved-')), pkg = join(app, 'node_modules', 'greet-macro'), main = join(app, 'main.ts');
  t.after(() => rmSync(app, { recursive: true, force: true }));
  mkdirSync(pkg, { recursive: true });
  const broken = (name) => writeFileSync(join(pkg, 'macro.ts'), `import { defineMacro } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<() => string>(() => { const ${name}: string = 1; });\n`);
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'greet-macro', type: 'module', exports: { './api': './api.ts' } }));
  writeFileSync(join(pkg, 'api.ts'), 'export { greeting } from "./macro.js" with { type: "macro" };\n');
  broken('first');
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'greet-app', type: 'module', dependencies: { 'greet-macro': '0.0.0' } }));
  writeFileSync(main, 'setInterval(() => {}, 1000);\n');
  const node = createNodeCliHost();
  let said = '', changes, failures = 0;
  const running = runCli({
    ...node,
    stdout: () => {},
    stderr: (text) => {
      said += text;
      if (text.includes('the macros did not build') && ++failures === 1) broken('second');
    },
    macros: { kind: 'native', runtimeNames: () => new Set(), load: () => { throw new Error('nothing builds'); }, start: () => { throw new Error('nothing builds'); } },
    watchSupport: { ...node.watchSupport, changes: (dirs) => (changes = node.watchSupport.changes(dirs)) },
  }, ['watch', '--run', main, '--jobs', '2', '--cache-dir', cache]);
  running.catch(() => {});
  try {
    await waitForMatch(() => said, /\[hot-ready\]/, COLD_START_MS);
    writeFileSync(main, 'import { greeting } from "greet-macro/api";\nsetInterval(() => { greeting(); }, 1000);\n');
    await waitForMatch(() => String(failures), /[1-9]/, COLD_START_MS);
    await waitForMatch(() => String(failures), /[2-9]/, 60000);
    assert.match(said, /macro\.ts:1:\d+: error TS2322/);
  } finally {
    changes?.close();
    await running;
  }
});

test('lith watch: a file a macro looked for above the project does not make the other files there its sources', { timeout: 170000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lith-macro-above-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app'), pkg = join(app, 'node_modules', 'above-macro');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'above-macro', type: 'module', exports: { './api': './api.ts' } }));
  writeFileSync(join(pkg, 'api.ts'), 'export { greeting } from "./macro.js" with { type: "macro" };\n');
  writeFileSync(join(pkg, 'macro.ts'), `import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void {
  const text = ctx.project.readText("../package.json") ?? "nothing above";
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), text.trim()));
}
`);
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'above-app', type: 'module', dependencies: { 'above-macro': '0.0.0' } }));
  writeFileSync(join(app, 'main.ts'), `import { greeting } from "above-macro/api";
setInterval(() => { console.error("text=" + greeting()); }, 10);
`);
  const child = spawn(nativeLith(), ['watch', '--run', join(app, 'main.ts'), '--jobs', '2', '--cache-dir', cache], {
    env: { ...process.env, LITH_LIBLITH_A: factoryArchive(), LITH_TIMING: '1' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  let output = '';
  child.stderr.on('data', b => { output += b; });
  child.stdout.on('data', b => { output += b; });
  {
    await using _watch = stopping(child);
    await waitForMatch(() => output, /text=nothing above/, 120000);
    await waitForMatch(() => output, /\[hot-ready\]/);
    // Another program's state file, then the file itself: the first round is the second one's
    writeFileSync(join(root, 'state.json'), '1');
    await new Promise(r => setTimeout(r, 1500));
    writeFileSync(join(root, 'package.json'), '{}');
    await waitForMatch(() => output, /text=\{\}/);
    assert.doesNotMatch(output, /state\.json/);
  }
});

// Each macro failure below is repaired by touching only a file a macro read: an existing one of a module that never runs, one
// that an expansion found missing, one that a finalizer found missing. The program that runs keeps its last good text.
test('lith watch: the files that failed macros read bring the build back', { timeout: COLD_START_MS + 170000 }, () => macroRecovery(false));
test('lith check agrees with --no-cache after an inspect-only finalizer failure', { timeout: COLD_START_MS + 170000 }, () => macroRecovery(true));

// A macro package of the project's own workspace, where people edit macros: a link in node_modules to a directory beside it
test('lith watch: an edit of a macro expands its call sites again, and a macro that does not build is not replaced', { timeout: COLD_START_MS * 2 + 170000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lith-macro-edit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app'), pkg = join(app, 'packages', 'greet-macro');
  mkdirSync(pkg, { recursive: true });
  mkdirSync(join(app, 'node_modules'));
  symlinkSync(pkg, join(app, 'node_modules', 'greet-macro'), process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'greet-macro', type: 'module', exports: { './api': './api.ts' } }));
  writeFileSync(join(pkg, 'api.ts'), 'export { greeting } from "./macro.js" with { type: "macro" };\n');
  // The text is in a file that the macro imports: every file of the macro program counts, not only its entry
  const words = (value) => writeFileSync(join(pkg, 'words.ts'), `export const word: string = ${value};\n`);
  words('"one"');
  writeFileSync(join(pkg, 'macro.ts'), `import { word } from "./words.ts";
import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void { ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), word)); }
`);
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'greet-app', type: 'module', dependencies: { 'greet-macro': 'workspace:*' } }));
  const main = join(app, 'main.ts');
  const source = (label) => `import { greeting } from "greet-macro/api";
setInterval(() => { console.error("${label}=" + greeting()); }, 10);
`;
  writeFileSync(main, source('text'));

  const child = spawn(nativeLith(), ['watch', '--run', main, '--jobs', '2', '--cache-dir', cache], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  t.after(() => stopGroup(child));
  let stderr = '';
  child.stderr.on('data', (b) => { stderr += b; });
  child.stdout.on('data', (b) => { stderr += b; });
  await waitForMatch(() => stderr, /text=one/, COLD_START_MS);
  await waitForMatch(() => stderr, /\[hot-ready\]/);

  words('"two"');
  await waitForMatch(() => stderr, /text=two/, COLD_START_MS); // the macro program is compiled again

  words('3');
  await waitForMatch(() => stderr, /the macros did not build/, COLD_START_MS);
  assert.match(stderr, /words\.ts:1:\d+: error/);
  const reported = stderr.length;
  writeFileSync(main, source('main'));
  await waitForMatch(() => stderr.slice(reported), /the macros did not build/, COLD_START_MS);
  await waitForMatch(() => stderr.slice(reported), /text=two/); // the old program goes on
  assert.doesNotMatch(stderr, /main=/, 'nothing is expanded with the old macro');

  words('"four"');
  await waitForMatch(() => stderr, /main=four/, COLD_START_MS);
  assert.equal(child.exitCode, null, 'lith watch itself keeps running');
});

async function macroRecovery(inspect) {
  const root = mkdtempSync(join(tmpdir(), 'lith-macro-recovery-'));
  const cache = mkdtempSync(join(tmpdir(), 'lith-macro-recovery-cache-'));
  try {
    cpSync(prepared, cache, { recursive: true });
    const app = join(root, 'app');
    const pkg = join(app, 'node_modules', 'greet-macro');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({
      name: 'greet-macro',
      type: 'module',
      exports: { './api': './api.ts' },
    }));
    writeFileSync(join(pkg, 'api.ts'), 'export { greeting } from "./macro.js" with { type: "macro" };\n');
    writeFileSync(join(pkg, 'macro.ts'), `
import { TK_CALL, TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<(name: string) => string>(expand); function expand(ctx: TirMacroContext): void {
  const name = ctx.reader.readStr(ctx.reader.readCallArgs(ctx.reader.at(ctx.site, TK_CALL))[0]!);
  const text = ctx.project.readText("data/" + name);
  if (text === undefined) throw new Error("no text " + name);
  if (text.startsWith("bad")) throw new Error("bad text " + name);
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), text.trim()));
}
import { defineFinalize, type TirFinalizeContext } from "@typelith/compiler/macro-sdk"; export const finalize = defineFinalize(finish); function finish(ctx: TirFinalizeContext): void {
  const name = ctx.project.readText("data/index.txt")!.trim();
  const text = ctx.project.readText("data/" + name);
  if (text === undefined) throw new Error("no final " + name);
  if (ctx.project.inspect && text === "bad") throw new Error("bad inspected finalizer");
}
`);
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'greet-app', type: 'module', dependencies: { 'greet-macro': '0.0.0' } }));
    mkdirSync(join(app, 'data'));
    const data = (name, text) => writeFileSync(join(app, 'data', name), text);
    data('main.txt', 'one\n');
    data('note.txt', 'note\n');
    data('index.txt', inspect ? 'inspect.txt\n' : 'main.txt\n');
    if (inspect) data('inspect.txt', 'good');
    // types.ts is compiled but never evaluated: only a type of it is used
    writeFileSync(join(app, 'types.ts'), 'import { greeting } from "greet-macro/api";\nexport type Text = string;\nexport const note: Text = greeting("note.txt");\n');
    const main = join(app, 'main.ts');
    const source = (file) => `import { greeting } from "greet-macro/api";
import type { Text } from "./types.js";
setInterval(() => { const text: Text = greeting("${file}"); console.error("text=" + text); }, 10);
`;
    writeFileSync(main, source('main.txt'));

    const mode = inspect ? ['dev', '--inspect=0'] : ['watch', '--run'];
    const env = { ...process.env, LITH_LIBLITH_A: inspect ? undefined : factoryArchive() };
    const child = spawn(nativeLith(), [...mode, main, '--jobs', '2', '--cache-dir', cache], {
      env, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    });
    let stderr = '';
    child.stderr.on('data', (b) => { stderr += b; });
    child.stdout.on('data', (b) => { stderr += b; });
    {
      await using _watch = stopping(child);
      await waitForMatch(() => stderr, /text=one/, inspect ? 120000 : COLD_START_MS);
      await waitForMatch(() => stderr, /\[hot-ready\]/);

      if (inspect) {
        data('inspect.txt', 'bad');
        await waitForMatch(() => stderr, /^\[hot-revision\].*bad inspected finalizer/m);
        const host = createNodeCliHost(env);
        host.cwd = () => app;
        const { connect } = host.control;
        let revision;
        host.control = { ...host.control, connect(url, timeout, open, message, close) {
          return connect(url, timeout, open, text => {
            const packet = JSON.parse(text);
            if (packet.id !== undefined) revision = packet.result;
            message(text);
          }, close);
        } };
        const check = (...flags) => runCli(host, ['check', main, '--jobs', '2', ...flags]);
        const fresh = await check('--no-cache');
        assert.equal(fresh, 0);
        assert.equal(revision, undefined);
        assert.equal(await check('--cache-dir', cache), fresh);
        assert.equal(revision?.code, 'compile');
        assert.match(revision.diagnostic, /bad inspected finalizer/);
        assert.equal(revision.checked, undefined);
        return;
      }

      data('note.txt', 'bad\n');
      await waitForMatch(() => stderr, /bad text note\.txt/);
      data('note.txt', 'note\n');
      data('main.txt', 'two\n');
      await waitForMatch(() => stderr, /text=two/);

      writeFileSync(main, source('later.txt'));
      await waitForMatch(() => stderr, /no text later\.txt/);
      data('later.txt', 'three\n');
      await waitForMatch(() => stderr, /text=three/);

      data('index.txt', 'last.txt\n');
      const failed = /^\[hot-revision\].*no final last\.txt/m;
      await waitForMatch(() => stderr, failed);
      const reported = stderr.length;
      data('later.txt', 'four\n');
      await waitForMatch(() => stderr.slice(reported), failed); // the build with the new text failed as well
      assert.doesNotMatch(stderr, /text=four/, 'the finalizer still fails');
      data('last.txt', '');
      await waitForMatch(() => stderr, /text=four/);
      assert.equal(child.exitCode, null, 'lith watch itself keeps running');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
  }
}

test('a file that a macro reads for the first time and that is saved before its directory is watched reaches the program', { timeout: 170000 }, async (t) => {
  const app = mkdtempSync(join(tmpdir(), 'lith-macro-new-')), pkg = join(app, 'node_modules/new-macro'), text = join(app, 'texts/greeting.txt'), main = join(app, 'main.ts');
  t.after(() => rmSync(app, { recursive: true, force: true }));
  for (const dir of [pkg, join(app, 'texts')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'new-macro', type: 'module', exports: { './api': './api.ts' } }));
  writeFileSync(join(pkg, 'api.ts'), 'export { greeting } from "./macro.js" with { type: "macro" };\n');
  writeFileSync(join(pkg, 'macro.ts'), `import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void { ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), ctx.project.readText("texts/greeting.txt") ?? "none")); }
`);
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'new-app', type: 'module', dependencies: { 'new-macro': '0.0.0' } }));
  writeFileSync(text, 'old');
  const seen = join(app, 'seen');
  const source = (first, value) => `import { writeFileSync } from "lith:fs";\n${first}\nfunction text(): string { return ${value}; }\nsetInterval(() => writeFileSync(${JSON.stringify(seen)}, text()), 100);\n`;
  writeFileSync(main, source('', '"plain"'));
  const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive(), LITH_TIMING: '1' });
  let log = '', ready = false, saved = false, changes;
  const { changes: watch } = host.watchSupport;
  host.watchSupport.changes = dirs => changes = watch(dirs);
  host.stderr = line => {
    log += line;
    // The macros have run, and nothing watches texts/ yet
    if (ready && !saved && line.startsWith('frontend phase reachability')) { saved = true; writeFileSync(text, 'new'); }
    if (line === '[hot-ready]\n' && !ready) { ready = true; writeFileSync(main, source('import { greeting } from "new-macro/api";', 'greeting()')); setTimeout(() => changes.close(), 60000).unref(); }
  };
  host.watchSupport.report = event => { if (event.decision === 'error') changes.close(); };
  const reached = setInterval(() => { if (existsSync(seen) && readFileSync(seen, 'utf8') === 'new') changes.close(); }, 50);
  t.after(() => clearInterval(reached));
  assert.equal(await runCli(host, ['watch', '--run', main, '--jobs', '2', '--cache-dir', cache]), 0, log);
  assert.equal(readFileSync(seen, 'utf8'), 'new', log);
});
