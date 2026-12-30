// Component sites and lazy props under `lith watch`: a component site is a direct call with a props literal of the written keys (dev: getters,
// typed by the getter-signature rule). A value-only edit of a prop applies in place and the component's local signal survives the
// remount (refresh). A shape edit (a key added) changes the literal class's methods, which hot reload does not migrate: the watch
// restarts the process with the reason, and the new process renders the new props (a fresh signal).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';
import { buildFirstLapis } from './support/first-lapis.mjs';
import { stopping } from './support/process-group.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));

before(buildFirstLapis);

const source = (site) => `
import * as proc from "lith:process";
import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { renderNativeTest } from "@lapisui/core/native-test";

const suffix = signal("!");
interface CardProps { label: string; tone?: string; size?: number; "data-note"?: string }
function Card({ label, tone = "plain", size = 0, ...rest }: CardProps) {
  const renders = signal(0);
  console.error("[card] " + JSON.stringify([proc.pid, label, tone, size, renders.value]));
  renders.value += 1;
  return <View class="p-2" {...rest}><Text>{label}</Text></View>;
}
const app = renderNativeTest(() => ${site}, {width: 120, height: 120});
app.frame();
setInterval(() => app.frame(), 50);
`;

test('a value-only edit of a component site applies in place with its state; a shape edit is a reported restart', async () => {
  const dir = mkdtempSync(join(root, 'tests/lapis-probe/hot-props-'));
  const file = join(dir, 'main.tsx');
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'hot-props', type: 'module', dependencies: { "@lapisui/core": 'file:../../../packages/lapis' },
      lith: { macros: { '@lapisui/compiler': {} } },
    }));
    const project = join(dir, 'tsconfig.json');
    writeFileSync(project, JSON.stringify({ extends: '../tsconfig.trace.json', files: ['main.tsx'], include: [] }));
    writeFileSync(file, source('<Card label={"first" + suffix.value} tone="a"/>'));
    const child = spawn(nativeLith(), ['watch', '--run',
      '--project', project, '--jobs', '4', '--no-line-tables'],
    { cwd: root, env: { ...process.env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference' },
      detached: true, stdio: ['ignore', 'inherit', 'pipe'] });
    await using _watch = stopping(child);
    const lines = [], cards = [], revisions = [];
    createInterface({ input: child.stderr }).on('line', line => {
      lines.push(line);
      if (line.startsWith('[card] ')) cards.push(JSON.parse(line.slice(7)));
      if (line.startsWith('[hot-revision] ')) revisions.push(JSON.parse(line.slice(15)));
    });
    async function until(done) {
      const deadline = Date.now() + 120000;
      while (!done()) {
        if (child.exitCode !== null || child.signalCode || Date.now() > deadline) assert.fail(lines.join('\n'));
        await delay(20);
      }
    }
    await until(() => lines.includes('[hot-ready]') && cards.length);
    const pid = cards[0][0];
    assert.deepEqual(cards, [[pid, 'first!', 'a', 0, 0]]);
    // value-only: a literal inside a getter and a static literal prop change; the props literal keeps its members
    writeFileSync(file, source('<Card label={"second" + suffix.value} tone="b"/>'));
    // Records are found by what they say, not by their number: a change to another watched file (the watch also reports files of
    // directories above the project) starts a round of its own, before the edit or already with it.
    await until(() => cards.some(card => card[1] === 'second!') && revisions.some(r => r.code === 'HOT_APPLIED' || r.decision === 'restart'));
    assert.ok(!revisions.some(r => r.decision === 'restart'), lines.join('\n'));
    assert.deepEqual(cards.slice(1), [[pid, 'second!', 'b', 0, 1]], 'same process, the signal kept');
    // shape: two keys added (one forwarded through rest)
    writeFileSync(file, source('<Card label={"third" + suffix.value} tone="b" size={4} data-note="card"/>'));
    await until(() => revisions.some(r => r.decision === 'restart') && cards.length > 2);
    assert.match(revisions.find(r => r.decision === 'restart').diagnostic, /object literal class (methods changed|removed)/);
    assert.notEqual(cards[2][0], pid);
    assert.deepEqual(cards[2].slice(1), ['third!', 'b', 4, 0]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
