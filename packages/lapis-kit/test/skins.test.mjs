import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildProgram, runProgram } from '../../compiler/test/support/build-program.mjs';
import { CONTROL, project } from './consumer.mjs';
import { sizes } from './sizes.ts';

let lines;
/** The lines of native/skins.tsx that start with `name`. */
function printed(name) {
  if (lines === undefined) {
    const out = mkdtempSync(join(tmpdir(), 'lapis-kit-skins-'));
    try {
      const exe = join(out, 'app');
      buildProgram(['--dev', '--jobs', '4', '--project', join(project, 'tsconfig.skins.json'), '-o', exe], { cwd: project });
      lines = runProgram(exe, [], { cwd: out, timeout: 30000, env: { ...process.env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference' } }).trim().split('\n');
    } finally { rmSync(out, { recursive: true, force: true }); }
  }
  return lines.filter(line => line.startsWith(name));
}

test('the text of a one-line field is in the middle of its content box, at the top of one that is too low; a text area starts at the top', () => {
  assert.deepEqual([...printed('Input'), ...printed('Field'), ...printed('Combobox'), ...printed('TextArea')],
    ['Input 0', 'Input, empty 0', 'Input, padded -4', 'Input, too low 5', 'Field.Input 0', 'Combobox.Input 0', 'TextArea -25']);
});
test('the text of tabs, toggles and headers is in the middle of its control', () => {
  assert.deepEqual([...printed('Tabs'), ...printed('ToggleGroup'), ...printed('Accordion'), ...printed('Collapsible')],
    ['Tabs.Trigger 0', 'ToggleGroup.Item 0', 'Accordion.Trigger 0', 'Collapsible.Trigger 0']);
});
test('a badge is as wide as its text', () => { assert.deepEqual(printed('Badge'), ['Badge as wide as its text true']); });
test('lith-barcode reads the native QR image in dark mode', () => {
  assert.deepEqual(printed('QR '), ['QR 01234567']);
});
test('a menu shows its current item, by key and by pointer, and no focus ring around the list', () => {
  assert.deepEqual([...printed('Menu'), ...printed('ContextMenu')], [
    'Menu, opened by the program: none | ring: none',
    'Menu, ArrowDown: Save | ring: none',
    'Menu, ArrowDown again: Copy | ring: none',
    'Menu, pointer on Save: Save | ring: none',
    'ContextMenu, secondary button: Save | ring: none',
    'ContextMenu, ArrowDown: Copy | ring: none',
    'ContextMenu, pointer on Save: Save | ring: none',
  ]);
});
test('the arrow of a popover has the border of the content on the edges that point away from it', () => {
  assert.deepEqual(printed('arrow'), [
    'arrow, bottom: borderT borderL in its color',
    'arrow, top: borderR borderB in its color',
    'arrow, right: borderB borderL in its color',
    'arrow, left: borderT borderR in its color',
  ]);
});
test('a column has its gap between its rows, and a list that is too low does not press them together', () => {
  assert.deepEqual([...printed('between'), ...printed('rows')], [
    'between, Card: 12', 'between, Popover: 4', 'between, Dialog: 12', 'between, Sheet: 12', 'between, Toast: 4', 'between, two toasts: 8',
    'between, Menu that fits its side: 4', 'between, Popover that fits its side: 4',
    'rows of a list that is too low: 32 1',
  ]);
});
test('the size a style gives is that of the whole box (web/overlays.mjs: in a browser too)', () => {
  assert.deepEqual(printed('size'), sizes.map(line => 'size: ' + line));
});
test('a placeholder has a color of its own; a checkbox shows a tick, or a dash while it is mixed', () => {
  assert.deepEqual([...printed('placeholder'), ...printed('Checkbox')], ['placeholder as a value: false', 'Checkbox, ticked: tick ', 'Checkbox, mixed:  dash']);
});
test('a finger switches the nearest checkbox around it, the mouse only the one under it (web/overlays.mjs: in a browser too)', () => {
  assert.deepEqual(printed('at '), ['at 17: finger none, mouse none', 'at 18.5: finger first, mouse none', 'at 41: finger first, mouse none', 'at 43: finger second, mouse none',
    'at 45: finger second, mouse second', 'at 67: finger none, mouse none']);
});
test('the list of a field is as wide as the field, and shows which value it has', () => {
  assert.deepEqual(printed('list,'), ['list, Select: 240 240 | Elm with a tick | Oak | line 20', 'list, Select with a width of its own: 240 100 | Elm | Oak with a tick | line 20',
    'list, Combobox: 240 240 | Elm | Oak with a tick | line 20']);
});
test('a dialog is in the middle of the window at any width', () => {
  assert.deepEqual(printed('dialog,'), ['dialog, 200 wide: 200 left 100 right 100', 'dialog, 320 wide: 320 left 40 right 40']);
});
test('a message that is too long scrolls in its dialog, the buttons stay in the window', () => {
  assert.deepEqual(printed('long'), [`long message: button ${CONTROL} in the window | message scrolls`]);
});
test('one word wider than a toast is broken inside, in its title and its description', () => {
  assert.deepEqual(printed('wide word'), ['wide word: several lines, several lines']);
});
test("a recipe of the application: a compound, the caller's classes, an override and what it extends win in turn", () => {
  assert.deepEqual(printed('recipe,'), ['recipe, compound: accent', 'recipe, classes: destructive', 'recipe, layer: muted', 'recipe, extends: primary',
    'recipe, a slot it does not have: an error']);
  assert.deepEqual(printed('context'), ['context: inside inner, outside none']);
});
test('a theme reaches through a portal and changes its color in place, a word being composed stays', () => {
  assert.deepEqual(printed('theme,'), ['theme, light: 123456cc | renders 1 | the field stays |  | ended 0',
    'theme, dark while composing: abcdefcc | renders 1 | the field stays | ni | ended 0', 'theme, committed: abcdefcc | renders 1 | the field stays | 你 | ended 1']);
});
