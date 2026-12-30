// The Web transform's parser process and the positions of its edits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { transform, decodeMappings } from '../dist/lapis-compiler/src/transform.js';
import { webComponent } from './support/jsx.mjs';

const LINES = [
  'import { View, Text } from "@lapisui/core";',
  'const emoji = "🧵🪡"; const afterEmoji = 1;',
  'type Gone = { a: string };',
  'export function Page(p: { title: string }) {',
  '  const label: string = `first ${p.title}',
  '  second 🧵 ${insideTemplate(1)} end`;',
  '  return (',
  '    <View',
  '      class="p-2"',
  '      id={idOf(p)}',
  '    >',
  '      <Text>🧵 {shown(label)}</Text>',
  '      {[1, 2].map((n: number) => <Text>{eachOne(n)}</Text>)}',
  '    </View>',
  '  );',
  '}',
  'const last = afterAll();',
];
const NAMES = ['afterEmoji', 'insideTemplate', 'idOf', 'shown', 'eachOne', 'last', 'afterAll'];

for (const [name, eol, mark] of [['LF', '\n', ''], ['CRLF, byte order mark', '\r\n', '\uFEFF']]) test(`a map leads every kept name back to its own column (${name})`, () => {
  const text = mark + LINES.join(eol), source = text.split(eol);
  const { code, map } = transform({ text, file: '/x/page.tsx' });
  assert.equal(map.sourcesContent[0], text);
  const output = code.split('\n'), mappings = decodeMappings(map.mappings);
  const at = (line, column) => mappings[line].filter(segment => segment[0] <= column).at(-1);
  for (const word of NAMES) {
    const line = output.findIndex(l => l.includes(word)), column = output[line].indexOf(word);
    const from = LINES.findIndex(l => l.includes(word));
    const [start, , toLine, toColumn] = at(line, column);
    assert.deepEqual([toLine, toColumn + column - start], [from, LINES[from].indexOf(word)], word);
  }
  // A generated call leads to the element it came from.
  const texts = output.flatMap((l, line) => [...l.matchAll(/_lapis_1\.jsxs?\(\w*Text\b/g)].map(m => at(line, m.index)));
  assert.deepEqual(texts.map(([, , line, column]) => [line, column]), [11, 12].map(n => [n, LINES[n].indexOf('<Text>')]));
  // Every segment names a real position, in output order.
  mappings.forEach((segments, line) => segments.forEach(([column, , toLine, toColumn], i) => {
    assert.ok(column <= output[line].length && (i === 0 || column >= segments[i - 1][0]));
    assert.ok(toColumn <= source[toLine].length);
  }));
});

test('attribute strings keep a backslash and a line break as written', async () => {
  const props = await webComponent('export default ((View) => <View id="a\\nb" title="one\ntwo"/>)(p => p);');
  const read = typeof props === 'function' ? props() : props;
  const { id, title } = read.props ?? read;
  assert.deepEqual([id, title], ['a\\nb', 'one\ntwo']);
});

const plugin = new URL('../dist/lapis-compiler/src/vite.js', import.meta.url).href;
const HEAD = `
import lapis from ${JSON.stringify(plugin)};
import { execFileSync } from 'node:child_process';
const parsers = () => execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8' }).split('\\n')
  .map(l => l.trim().split(/\\s+/)).filter(([, parent, ...args]) => +parent === process.pid && args.includes('--api')).map(([pid]) => +pid);
const plugin = lapis();
// A new file each time: the plugin keeps the result of an unchanged one.
let file = 0;
const run = () => plugin.transform("export const a = <div>{b.value}</div>;", "f" + ++file + ".tsx").code;
`;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function ended(pid) {
  for (let i = 0; i < 200 && alive(pid); i++) await sleep(25);
  return !alive(pid);
}

test('one parser process serves every file, ends with the build and is replaced after a crash', { skip: process.platform === 'win32' }, async () => {
  const script = HEAD + `
const code = run(); run();
const first = parsers();
plugin.closeBundle();
const closed = parsers();
const again = run() === code;
const second = parsers();
process.kill(second[0], 'SIGKILL');
let message = '';
try { run(); } catch (error) { message = error.message; }
const recovered = run() === code;
console.log(JSON.stringify({ first, closed, again, second, message, recovered, last: parsers() }));`;
  const r = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
  assert.equal(r.first.length, 1);
  assert.deepEqual(r.closed, []);
  assert.ok(r.again && r.recovered);
  assert.equal(r.second.length, 1);
  assert.match(r.message, /^the TypeScript parser process failed on f4\.tsx: /);
  assert.equal(r.last.length, 1);
  assert.ok(await ended(r.last[0]), 'the parser outlived its process');
});

test('a killed dev server leaves no parser behind', { skip: process.platform === 'win32' }, async () => {
  const server = spawn(process.execPath, ['--input-type=module', '-e', HEAD + `run(); console.log(parsers()[0]); setInterval(() => {}, 1000);`],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  const [out] = await once(server.stdout, 'data');
  const parser = +String(out);
  assert.ok(alive(parser));
  server.kill('SIGKILL');
  await once(server, 'exit');
  assert.ok(await ended(parser));
});
