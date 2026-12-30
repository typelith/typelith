import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';
import { buildProgram } from './support/build-program.mjs';
import { stopGroup } from './support/process-group.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));

// The first Lapis program of an empty cache takes minutes of its own: the macro program, std and Lapis. It is built here, under
// the limit of a build, so that the waits of the tests are for the watch and its edits.
before(() => {
  const dir = mkdtempSync(join(root, 'tests/lapis-probe/hot-first-'));
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'hot-first', type: 'module', dependencies: { "@lapisui/core": 'file:../../../packages/lapis' },
      lith: { macros: { '@lapisui/compiler': {} } },
    }));
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: '../tsconfig.trace.json', files: ['main.tsx'], include: [] }));
    writeFileSync(join(dir, 'main.tsx'), 'import { View } from "@lapisui/core";\nimport { renderNativeTest } from "@lapisui/core/native-test";\n' +
      'renderNativeTest(() => <View class="p-2"/>, {width: 120, height: 120}).frame();\n');
    buildProgram(['--project', join(dir, 'tsconfig.json'), '--jobs', '4', '--no-line-tables', '-o', join(dir, 'app')], { cwd: root });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test('watch remounts a component with its local signal after each applied edit', async () => {
  // The probe reads renderer internals (@lapisui/core/native, @lapisui/core/native-test), which is sealed from apps: it uses the probe mapping.
  const dir = mkdtempSync(join(root, 'tests/lapis-probe/hot-counter-'));
  const file = join(dir, 'main.tsx');
  const source = `
import * as proc from "lith:process";
import { View } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { NativeElement } from "@lapisui/core/native";
import { renderNativeTest, styleOf, iconOf } from "@lapisui/core/native-test";

function Counter() {
  const count = signal(0);
  const fresh = signal(3, {reset: true});
  console.error("[counter] " + JSON.stringify([proc.pid, "first", count.value, fresh.value]));
  console.error("[tables] " + JSON.stringify([styleOf("p-2"), iconOf("star")]));
  count.value += 7;
  fresh.value = 99;
  return <View class="p-2" ref={el => {
    if (!(el instanceof NativeElement)) throw new Error("missing native host");
    let order = "";
    el.host.afterLayout(() => { order += "a"; });
    el.host.afterLayout(() => { console.error("[layout] " + order + "b"); });
  }}>{count.value}</View>;
}
const app = renderNativeTest(() => <Counter/>, {width: 120, height: 120});
app.frame();
setInterval(() => app.frame(), 50);
`;
  let child;
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'hot-counter', type: 'module', dependencies: { "@lapisui/core": 'file:../../../packages/lapis' },
      lith: { macros: { '@lapisui/compiler': {} } },
    }));
    const project = join(dir, 'tsconfig.json');
    writeFileSync(project, JSON.stringify({ extends: '../tsconfig.trace.json', files: ['main.tsx'], include: [] }));
    writeFileSync(file, source);
    // Before the watch starts: files written while it runs may arrive as two changes, and each change is a revision.
    writeFileSync(join(dir, 'bad.ts'), 'throw new Error("abort tables"); export function bad() { return 1; }');
    child = spawn(nativeLith(), ['watch', '--run',
      '--project', project, '--jobs', '4', '--no-line-tables'],
    { cwd: root, env: { ...process.env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference' },
      detached: true, stdio: ['ignore', 'inherit', 'pipe'] });
    const lines = [], renders = [], revisions = [], layouts = [], tables = [];
    createInterface({ input: child.stderr }).on('line', line => {
      lines.push(line);
      if (line.startsWith('[tables] ')) tables.push(JSON.parse(line.slice(9)));
      if (line.startsWith('[layout] ')) layouts.push(line.slice(9));
      if (line.startsWith('[counter] ')) renders.push(JSON.parse(line.slice(10)));
      if (line.startsWith('[hot-revision] ')) revisions.push(JSON.parse(line.slice(15)));
    });
    async function until(done) {
      const deadline = Date.now() + 120000;
      while (!done()) {
        if (child.exitCode !== null || child.signalCode || Date.now() > deadline) assert.fail(lines.join('\n'));
        await delay(20);
      }
    }
    await until(() => lines.includes('[hot-ready]') && renders.length && layouts.length);
    const pid = renders[0][0];
    assert.deepEqual(renders, [[pid, 'first', 0, 3]]);
    assert.equal(tables[0][1], 1);
    const edit = (label, style, icon) => source.replace('"first"', JSON.stringify(label))
      .replaceAll('"p-2"', JSON.stringify(style)).replace('"star"', JSON.stringify(icon));
    // If a failed revision leaks a slot, the next icon will have ID 3.
    writeFileSync(file, 'import { bad } from "./bad.js"; export function probe() { return bad(); }\n' +
      edit('rejected', 'p-4', 'home'));
    await until(() => revisions.length > 0);
    assert.equal(revisions[0].code, 'HOT_ABORTED_INIT', lines.join('\n'));
    assert.equal(tables.length, 1);
    for (const [index, label] of ['second', 'third'].entries()) {
      writeFileSync(file, index ? edit(label, 'p-2', 'star') : edit(label, 'p-8', 'search'));
      await until(() => revisions.length > index + 1);
      assert.equal(revisions[index + 1].code, 'HOT_APPLIED', lines.join('\n'));
      await until(() => renders.length > index + 1 && layouts.length > index + 1);
      assert.deepEqual(renders[index + 1], [pid, label, 7 * (index + 1), 3]);
    }
    assert.deepEqual(tables.map(t => t[1]), [1, 2, 1]);
    assert.ok(tables[0][0] > 0 && tables[1][0] > 0);
    assert.notEqual(tables[0][0], tables[1][0]);
    assert.equal(tables[0][0], tables[2][0]);
    assert.deepEqual(layouts, ['ab', 'ab', 'ab']);
  } finally {
    if (child) await stopGroup(child);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a theme edit restarts the program with its reason and changes the layout', async () => {
  const dir = mkdtempSync(join(root, 'tests/lapis-probe/hot-theme-'));
  let child;
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'hot-theme', type: 'module', dependencies: { "@lapisui/core": 'file:../../../packages/lapis' },
      lith: { macros: { '@lapisui/compiler': {} } },
    }));
    const project = join(dir, 'tsconfig.json');
    writeFileSync(project, JSON.stringify({ extends: '../tsconfig.trace.json', files: ['main.tsx'], include: [] }));
    const theme = width => writeFileSync(join(dir, 'lith.theme.ts'), `export default { spacing: { panel: ${width} } };\n`);
    theme(100);
    writeFileSync(join(dir, 'main.tsx'), `
import { View } from "@lapisui/core";
import { NativeElement } from "@lapisui/core/native";
import { renderNativeTest } from "@lapisui/core/native-test";

let panel: NativeElement | undefined;
const app = renderNativeTest(() => <View class="flex flex-row"><View class="h-2 w-panel" ref={el => {
  if (el instanceof NativeElement) panel = el;
}}/></View>, {width: 400, height: 120});
let last = -1;
setInterval(() => {
  app.frame();
  const width = panel!.getBoundingClientRect().width;
  if (width !== last) { last = width; console.error("[width] " + width); }
}, 20);
`);
    child = spawn(nativeLith(), ['watch', '--run',
      '--project', project, '--jobs', '4', '--no-line-tables'],
    { cwd: root, env: { ...process.env, LITH_UI_RENDERER: 'reference' },
      detached: true, stdio: ['ignore', 'inherit', 'pipe'] });
    let log = '';
    child.stderr.on('data', chunk => { log += chunk; });
    const until = async pattern => {
      const deadline = Date.now() + 120000;
      while (!pattern.test(log)) {
        if (child.exitCode !== null || child.signalCode || Date.now() > deadline) assert.fail(`${pattern}\n${log}`);
        await delay(20);
      }
    };
    await until(/\[hot-ready\][^]*\[width\] 100\n|\[width\] 100\n[^]*\[hot-ready\]/);
    theme(200);
    await until(/\[hot-revision\] /);
    await until(/\[width\] 200\n/);
    assert.match(log, /\[hot-restart\] module .* initialization changed/);
  } finally {
    if (child) await stopGroup(child);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an added reactive child keeps the process, the scroll position, the input draft and the focus', async () => {
  const dir = mkdtempSync(join(root, 'tests/lapis-probe/hot-view-'));
  const file = join(dir, 'main.tsx');
  const source = (version, extra) => `
import * as proc from "lith:process";
import { View, Text, Input, Scroll } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { NativeElement, nativeNode } from "@lapisui/core/native";
import { renderNativeTest, activeElement } from "@lapisui/core/native-test";

const version: string = "${version}";
let list: NativeElement | undefined, field: NativeElement | undefined, typed = false;

function Panel() {
  const lot = signal(46);
  return <View>
    ${extra}
    <Text>{"held " + lot.value}</Text>
    <Scroll id="list" class="w-40 h-20" ref={el => { if (el instanceof NativeElement) list = el; }}>
      <View class="h-40"/>
      <Input id="draft" ref={el => { if (el instanceof NativeElement) field = el; }}/>
      <View class="h-40"/>
    </Scroll>
  </View>;
}
const app = renderNativeTest(() => <Panel/>, {width: 200, height: 160});
setInterval(() => {
  app.frame();
  if (version === "first" && !typed) {
    typed = true;
    field!.value = "batch 46";
    field!.focus();
    list!.scrollTo(0, 40);
  }
  console.error("[view] " + JSON.stringify([proc.pid, version, list!.scrollTop, field!.value, activeElement() === nativeNode(field!)]));
}, 50);
`;
  let child;
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'hot-view', type: 'module', dependencies: { "@lapisui/core": 'file:../../../packages/lapis' },
      lith: { macros: { '@lapisui/compiler': {} } },
    }));
    const project = join(dir, 'tsconfig.json');
    writeFileSync(project, JSON.stringify({ extends: '../tsconfig.trace.json', files: ['main.tsx'], include: [] }));
    writeFileSync(file, source('first', ''));
    child = spawn(nativeLith(), ['watch', '--run',
      '--project', project, '--jobs', '4', '--no-line-tables'],
    { cwd: root, env: { ...process.env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference' },
      detached: true, stdio: ['ignore', 'inherit', 'pipe'] });
    const lines = [], views = [];
    createInterface({ input: child.stderr }).on('line', line => {
      if (line.startsWith('[view] ')) views.push(JSON.parse(line.slice(7)));
      else lines.push(line);
    });
    async function until(done) {
      const deadline = Date.now() + 120000;
      while (!done()) {
        if (child.exitCode !== null || child.signalCode || Date.now() > deadline)
          assert.fail(lines.join('\n') + '\n' + JSON.stringify(views.at(-1)));
        await delay(20);
      }
    }
    const last = version => views.findLast(view => view[1] === version);
    const holds = view => view?.[2] === 40 && view[3] === 'batch 46' && view[4] === true;
    await until(() => lines.includes('[hot-ready]') && holds(last('first')));
    const pid = last('first')[0];
    writeFileSync(file, source('second', '<Text>{"lot " + lot.value}</Text>'));
    await until(() => holds(last('second')));
    assert.deepEqual(last('second'), [pid, 'second', 40, 'batch 46', true]);
    assert.ok(!lines.some(line => line.includes('[hot-restart]')), lines.join('\n'));
  } finally {
    if (child) await stopGroup(child);
    rmSync(dir, { recursive: true, force: true });
  }
});
