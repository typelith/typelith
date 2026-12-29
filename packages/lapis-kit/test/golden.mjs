// The reference pictures of the gallery (native/main.ts): each sample drawn by the reference renderer in light and dark, and its
// accessibility tree before and after an action. golden.test.mjs compares them with frames.expected.
//   node test/golden.mjs --record [name ...]   writes frames.expected: all samples, or only those named
// The reference renderer has fonts of its own (crates/lapis/src/ui/text.rs), and the samples see nothing of the desktop session.
import { basename, join, resolve } from 'node:path';
import { mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { project } from './consumer.mjs';
import { buildProgram } from "../../compiler/test/support/build-program.mjs";
import { decodePng } from '../../compiler/src/driver/inspector/png.ts';

const root = resolve(import.meta.dirname, '../../..');
/** The pictures stay here to be looked at: <name>-light.png and <name>-dark.png. */
export const out = join(root, 'out/lapis-kit');
const exe = join(out, 'gallery'), frames = join(import.meta.dirname, 'frames.expected');
export const names = 'Button IconButton ToggleGroup Input TextArea Checkbox Switch RadioGroup Select Combobox Slider Form Field Dialog AlertDialog Sheet Popover HoverCard Menu ContextMenu Tooltip Toaster Progress Tabs Accordion Collapsible ScrollArea Swipeable Card Badge Avatar Skeleton ListRow Carousel MaskedInput Helpers confirm alert States Disabled MenuChoices LongConfirm'.split(' ');
export const expected = () => JSON.parse(readFileSync(frames, 'utf8'));

export function build() {
  mkdirSync(out, { recursive: true });
  buildProgram(['--dev', '--jobs', '4', '--project', join(project, 'tsconfig.json'), '-o', exe], { cwd: project });
}

// Compare exact decoded samples, independent of PNG compression and filter choices.
function pixels(path) {
  const { w, h, data } = decodePng(readFileSync(path));
  assert.deepEqual([w, h], [360, 240]);
  assert.ok(data.some((v, i) => v !== data[i % 4]), 'blank ' + path);
  return createHash('sha256').update(data).digest('hex');
}

/** One sample: a digest of each picture, and the two trees. */
export async function draw(name) {
  const files = ['light', 'dark'].map(scheme => join(out, `${name}-${scheme}.png`));
  for (const file of files) rmSync(file, { force: true });
  const { DISPLAY, WAYLAND_DISPLAY, DBUS_SESSION_BUS_ADDRESS, LITH_UI_SCALE, ...env } = process.env;
  const { stdout } = await promisify(execFile)(exe, [name], { cwd: out, timeout: 120_000, encoding: 'utf8',
    env: { ...env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference', LITH_UI_A11Y: '1' } });
  const [before, after] = stdout.split('AFTER\n');
  assert.match(before, /^- Window/);
  assert.match(after, /^- Window/);
  if (name==='Tooltip') assert.match(before,/Tooltip "Learn more"/);
  if (name==='HoverCard') assert.match(before,/Label "Ada Lovelace"/);
  if (name==='Combobox') assert.match(before,/ListBoxOption "Elm" \[selected\]/);
  if (name==='ToggleGroup') assert.match(after,/Button "List" \[on\]/);
  if (name==='MaskedInput') assert.match(after,/TextInput "PIN" \[value=17\]/);
  if (name==='Slider') assert.match(after,/Slider "Volume" \[value=41\]/);
  const [light, dark] = files.map(pixels);
  assert.notEqual(light, dark, name + ' did not switch palette');
  return { light, dark, tree: stdout.trim().split('\n') };
}

if (import.meta.main) {
  const chosen = process.argv.slice(2).filter(arg => arg !== '--record');
  assert.ok(process.argv.includes('--record') && chosen.every(name => names.includes(name)), `usage: node ${basename(import.meta.filename)} --record [name ...]`);
  build();
  const kept = expected(), actual = {};
  for (const name of names) actual[name] = chosen.length === 0 || chosen.includes(name) ? await draw(name) : kept[name];
  writeFileSync(frames, JSON.stringify(actual, null, 2) + '\n');
}
