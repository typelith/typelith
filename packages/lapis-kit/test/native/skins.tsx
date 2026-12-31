// The skins as the native engine resolves and lays them out: where the text of a control sits, what shows the current item of a
// menu, the outline of a popover's arrow, and what a recipe and a theme of the application's own give. All of it in one process, an app after another.
import { cls, createContext, Input, Portal, Text, Theme, variants, View, type Child, type Element } from '@lapisui/core';
import * as U from '@lapisui/kit';
import { QrCode } from '@lapisui/kit/qr';
import { readQr } from '../../../camera/test/read-qr.js';
import { pixel } from '../../../lapis/src/compositor.js';
import { boxes, sizes } from '../sizes.js';
import { firstChildOf, nextSiblingOf, nodeH, parentOf, renderNativeTest, styleField, textOf, kindOf } from '../../../lapis/src/host/testing/probe.js';
import { screenPos } from '../../../lapis/src/host/window/geometry.js';
import { nativeNode } from '../../../lapis/src/native.js';
import { FIELDS } from '../../../lapis-compiler/src/generated/style-fields.js';

const els = new Map<string, Element>();
const mark = (name: string) => (element: Element | undefined): void => { if (element) els.set(name, element); };
const node = (name: string): number => nativeNode(els.get(name)!);
const field = (name: string, of: string): number => { const i = (FIELDS as readonly string[]).indexOf(of); return styleField(node(name), i <= 88 ? i : i + 7); };
const label = (name: string): Child => <Text ref={mark(name)}>{name}</Text>;

/** How far the middle of the text is from the middle of the control, in px. */
function off(control: string, text: { top: number; height: number }): number {
  const box = els.get(control)!.getBoundingClientRect();
  return Math.round((text.top + text.height / 2 - box.top - box.height / 2) * 100) / 100;
}
const inner = (name: string): { top: number; height: number } => { const n = firstChildOf(node(name)); return { top: screenPos(n, 1), height: nodeH(n) }; };

function text(): void {
  const app = renderNativeTest(() => <View>
    <U.Input ref={mark('Input')} defaultValue="Boston" />
    <U.Input ref={mark('Input, empty')} placeholder="City" />
    <U.Input ref={mark('Input, padded')} defaultValue="Boston" style={{ height: 32, paddingBottom: 8 }} />
    <U.Input ref={mark('Input, too low')} defaultValue="Boston" style={{ height: 12 }} />
    <U.Field><U.Field.Input ref={mark('Field.Input')} /></U.Field>
    <U.Combobox options={['Elm']} defaultValue="Elm"><U.Combobox.Input ref={mark('Combobox.Input')} /></U.Combobox>
    <U.TextArea ref={mark('TextArea')} defaultValue="Notes" />
    <U.Tabs defaultValue="a"><U.Tabs.List><U.Tabs.Trigger ref={mark('Tabs.Trigger')} value="a">{label('All')}</U.Tabs.Trigger></U.Tabs.List></U.Tabs>
    <U.ToggleGroup><U.ToggleGroup.Item ref={mark('ToggleGroup.Item')} value="g">{label('Grid')}</U.ToggleGroup.Item></U.ToggleGroup>
    <U.Accordion type="single"><U.Accordion.Item value="a"><U.Accordion.Trigger ref={mark('Accordion.Trigger')}>{label('Details')}</U.Accordion.Trigger></U.Accordion.Item></U.Accordion>
    <U.Collapsible><U.Collapsible.Trigger ref={mark('Collapsible.Trigger')}>{label('Advanced')}</U.Collapsible.Trigger></U.Collapsible>
    <U.Checkbox defaultChecked><U.Checkbox.Indicator ref={mark('ticked')} /></U.Checkbox>
    <U.Checkbox checked="indeterminate"><U.Checkbox.Indicator ref={mark('mixed')} /></U.Checkbox>
    <U.Card ref={mark('Card')}><Text>Workspace</Text><U.Badge ref={mark('Badge')}>Team</U.Badge></U.Card>
  </View>, { width: 400, height: 900 });
  app.frame();
  for (const name of ['Input', 'Input, empty', 'Input, padded', 'Input, too low', 'Field.Input', 'Combobox.Input', 'TextArea']) console.log(name, off(name, inner(name)));
  for (const [name, of] of [['Tabs.Trigger', 'All'], ['ToggleGroup.Item', 'Grid'], ['Accordion.Trigger', 'Details'], ['Collapsible.Trigger', 'Advanced']] as const) {
    console.log(name, off(name, els.get(of)!.getBoundingClientRect()));
  }
  console.log('placeholder as a value:', field('Input, empty', 'color') === field('Input', 'color'));
  for (const name of ['ticked', 'mixed']) { const tick = firstChildOf(node(name)), seen = (n: number): boolean => n !== 0 && nodeH(n) > 0; console.log('Checkbox,', name + ':', seen(tick) ? 'tick' : '', tick !== 0 && seen(nextSiblingOf(tick)) ? 'dash' : ''); }
  console.log('Badge as wide as its text', els.get('Badge')!.getBoundingClientRect().width < 60);
  app.stop();
}

/** The current item has the accent behind it; the default focus ring (an outline) is on neither the list nor the item. */
function current(when: string, names: readonly string[]): void {
  console.log(when + ':', names.filter(name => field(name, 'bg') !== 0).join(' ') || 'none', '| ring:', ['list', ...names].filter(name => field(name, 'outlineW') > 0).join(' ') || 'none');
}
const at = { position: 'absolute', left: 20, top: 20, width: 120, height: 40 } as const, items = ['Save', 'Copy'] as const;
const centre = (name: string): [number, number] => { const b = els.get(name)!.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; };
function menu(): void {
  const app = renderNativeTest(() => <U.Menu defaultOpen>
    <U.Menu.Trigger style={at}>File</U.Menu.Trigger>
    <U.Menu.Content ref={mark('list')}><U.Menu.Item ref={mark('Save')}>Save</U.Menu.Item><U.Menu.Item ref={mark('Copy')}>Copy</U.Menu.Item></U.Menu.Content>
  </U.Menu>, { width: 400, height: 300 });
  app.frame(); current('Menu, opened by the program', items);
  app.press('ArrowDown'); app.frame(); current('Menu, ArrowDown', items);
  app.press('ArrowDown'); app.frame(); current('Menu, ArrowDown again', items);
  app.move(...centre('Save')); app.frame(); current('Menu, pointer on Save', items);
  app.stop();
}
function contextMenu(): void {
  const app = renderNativeTest(() => <U.ContextMenu>
    <U.ContextMenu.Trigger style={at}>Document</U.ContextMenu.Trigger>
    <U.ContextMenu.Content ref={mark('list')}><U.ContextMenu.Item ref={mark('Save')}>Save</U.ContextMenu.Item><U.ContextMenu.Item ref={mark('Copy')}>Copy</U.ContextMenu.Item></U.ContextMenu.Content>
  </U.ContextMenu>, { width: 400, height: 300 });
  app.frame(); app.contextMenu(40, 40); app.frame(); app.frame(); current('ContextMenu, secondary button', items);
  app.press('ArrowDown'); app.frame(); current('ContextMenu, ArrowDown', items);
  app.move(...centre('Save')); app.frame(); current('ContextMenu, pointer on Save', items);
  app.stop();
}

/** The two edges of the arrow that point away from the content continue its border. */
function arrows(): void {
  const app = renderNativeTest(() => <View>{(['bottom', 'top', 'right', 'left'] as const).map((side, i) => <U.Popover defaultOpen>
    <U.Popover.Trigger style={{ position: 'absolute', left: 300, top: 100 + i * 120, width: 80, height: 40 }}>More</U.Popover.Trigger>
    <U.Popover.Content ref={mark('content ' + side)} placement={side}><U.Popover.Arrow ref={mark(side)} />Details</U.Popover.Content>
  </U.Popover>)}</View>, { width: 700, height: 700 });
  app.frame();
  for (const side of ['bottom', 'top', 'right', 'left']) {
    const edges = ['borderT', 'borderR', 'borderB', 'borderL'].filter(edge => field(side, edge) > 0).join(' ');
    console.log('arrow,', side + ':', edges || 'no border', field(side, 'borderColor') === field('content ' + side, 'borderColor') ? 'in its color' : 'in another color');
  }
  app.stop();
}

let root = 0;
/** The element around the text that says `words`, or `up` further ones. */
const said = (words: string, up: number = 0): number => {
  const find = (n: number): number => {
    if (kindOf(n) === 4 && textOf(n) === words) return n;
    for (let c = firstChildOf(n); c !== 0; c = nextSiblingOf(c)) { const hit = find(c); if (hit !== 0) return hit; }
    return 0;
  };
  let n = parentOf(find(root));
  for (let i = 0; i < up; i++) n = parentOf(n);
  return n;
};
/** The space between the lines a column shows, and what a column that is too low leaves of its rows. */
function columns(): void {
  const show = (name: string, render: () => Child, first: string, second: string, up: number = 0): void => {
    const app = renderNativeTest(render, { width: 400, height: 600 });
    root = app.root;
    app.frame(); app.frame();
    const a = said(first, up), b = said(second, up);
    console.log('between, ' + name + ':', Math.abs(screenPos(b, 1) - screenPos(a, 1)) - nodeH(screenPos(a, 1) < screenPos(b, 1) ? a : b));
    app.stop();
  };
  show('Card', () => <U.Card><Text>Name</Text><Text>Details</Text></U.Card>, 'Name', 'Details');
  show('Popover', () => <U.Popover defaultOpen><U.Popover.Trigger>More</U.Popover.Trigger><U.Popover.Content><Text>Name</Text><Text>Details</Text></U.Popover.Content></U.Popover>, 'Name', 'Details');
  show('Dialog', () => <U.Dialog defaultOpen><U.Dialog.Portal><U.Dialog.Popup><U.Dialog.Title>Name</U.Dialog.Title><U.Dialog.Description>Details</U.Dialog.Description></U.Dialog.Popup></U.Dialog.Portal></U.Dialog>, 'Name', 'Details');
  show('Sheet', () => <U.Sheet defaultOpen><U.Sheet.Portal><U.Sheet.Popup><U.Sheet.Title>Name</U.Sheet.Title><U.Sheet.Description>Details</U.Sheet.Description></U.Sheet.Popup></U.Sheet.Portal></U.Sheet>, 'Name', 'Details');
  const toasts = (): Child => {
    U.toast('Saved', { duration: Infinity, description: 'Synced' });
    U.toast('Sent', { duration: Infinity, description: 'Delivered' });
    return <U.Toaster />;
  };
  show('Toast', toasts, 'Saved', 'Synced');
  show('two toasts', toasts, 'Saved', 'Sent', 1);
  const app = renderNativeTest(() => <U.Menu defaultOpen><U.Menu.Trigger>File</U.Menu.Trigger><U.Menu.Content style={{ maxHeight: 60 }}>
    <U.Menu.Item ref={mark('row')}>Save</U.Menu.Item><U.Menu.Separator ref={mark('line')} /><U.Menu.Item>Copy</U.Menu.Item>
  </U.Menu.Content></U.Menu>, { width: 400, height: 600 });
  app.frame();
  console.log('rows of a list that is too low:', ['row', 'line'].map(name => nodeH(node(name))).join(' '));
  app.stop();
  show('Menu that fits its side', () => <U.Menu defaultOpen><U.Menu.Trigger>File</U.Menu.Trigger><U.Menu.Content fit><U.Menu.Item>Save</U.Menu.Item><U.Menu.Item>Copy</U.Menu.Item></U.Menu.Content></U.Menu>, 'Save', 'Copy');
  show('Popover that fits its side', () => <U.Popover defaultOpen><U.Popover.Trigger>More</U.Popover.Trigger><U.Popover.Content fit><Text>Name</Text><Text>Details</Text></U.Popover.Content></U.Popover>, 'Name', 'Details');
}
function size(): void {
  const app = renderNativeTest(() => boxes(mark), { width: 400, height: 900 });
  app.frame();
  for (const line of sizes) {
    const name = line.replace(/( \d+){2}$/, ''), box = els.get(name)!.getBoundingClientRect();
    console.log('size:', name, box.width, box.height);
  }
  app.stop();
}
/** The list of a field, in the first frame it is open: its width, which value has a tick, and the height of a line of its text. */
function lists(): void {
  const row = (name: string): string => { const tick = nextSiblingOf(firstChildOf(node(name))); return name + (tick !== 0 && nodeH(tick) > 0 ? ' with a tick' : ''); };
  const show = (name: string, render: () => Child): void => {
    const app = renderNativeTest(() => <View style={{ width: 240 }}>{render()}</View>, { width: 400, height: 300 });
    app.frame();
    if (name === 'Combobox') { app.click(...centre('field')); app.frame(); }
    console.log('list, ' + name + ':', els.get('field')!.getBoundingClientRect().width, els.get('list')!.getBoundingClientRect().width, '|', row('Elm'), '|', row('Oak'), '| line', els.get('one')!.getBoundingClientRect().height);
    app.stop();
  };
  const word = (name: string): Child => <Text ref={mark(name)}>{name}</Text>;
  show('Select', () => <U.Select defaultOpen defaultValue="Elm"><U.Select.Trigger ref={mark('field')}><U.Select.Value /></U.Select.Trigger>
    <U.Select.Content ref={mark('list')}><U.Select.Item ref={mark('Elm')} value="Elm">{word('one')}</U.Select.Item><U.Select.Item ref={mark('Oak')} value="Oak">Oak</U.Select.Item></U.Select.Content></U.Select>);
  show('Select with a width of its own', () => <U.Select defaultOpen defaultValue="Oak"><U.Select.Trigger ref={mark('field')}><U.Select.Value /></U.Select.Trigger>
    <U.Select.Content ref={mark('list')} style={{ minWidth: 0, width: 100 }}><U.Select.Item ref={mark('Elm')} value="Elm">{word('one')}</U.Select.Item><U.Select.Item ref={mark('Oak')} value="Oak">Oak</U.Select.Item></U.Select.Content></U.Select>);
  show('Combobox', () => <U.Combobox options={['Elm', 'Oak']} defaultValue="Oak"><U.Combobox.Input ref={mark('field')} />
    <U.Combobox.Popup ref={mark('list')}><U.Combobox.Option ref={mark('Elm')} index={0}>{word('one')}</U.Combobox.Option><U.Combobox.Option ref={mark('Oak')} index={1} /></U.Combobox.Popup></U.Combobox>);
}
/** A dialog of any width has as much of the window on its left as on its right. */
function centred(): void {
  for (const width of [200, 320]) {
    const app = renderNativeTest(() => <U.Dialog defaultOpen><U.Dialog.Portal><U.Dialog.Popup ref={mark('popup')} style={{ width }}><U.Dialog.Title>Name</U.Dialog.Title></U.Dialog.Popup></U.Dialog.Portal></U.Dialog>, { width: 400, height: 300 });
    app.frame(); app.advance(400);
    const box = els.get('popup')!.getBoundingClientRect();
    console.log('dialog, ' + width + ' wide:', box.width, 'left', box.left, 'right', 400 - box.left - box.width);
    app.stop();
  }
}
/** A message that is too long for the window scrolls in the dialog, above buttons that stay in the window at their size. */
function long(): void {
  const app = renderNativeTest(() => <U.Button ref={mark('ask')} onClick={() => { void U.confirm('Everything in this folder goes too. '.repeat(20), { title: 'Remove?' }); }}>Ask</U.Button>, { width: 360, height: 240 });
  app.frame(); app.click(...centre('ask')); app.frame(); app.advance(400);
  root = app.root;
  const ok = said('OK'), at = screenPos(ok, 1);
  const text = said('Everything in this folder goes too. '.repeat(20));
  console.log('long message:', 'button', nodeH(ok), at > 120 && at + nodeH(ok) <= 240 ? 'in the window' : 'at ' + at, '| message', nodeH(parentOf(text)) < nodeH(text) ? 'scrolls' : 'does not scroll');
  app.stop();
}
/** One word that is wider than a message of the corner is broken inside, in its title and in what follows. */
function words(): void {
  const word = "DBUS_SESSION_BUS_ADDRESS".repeat(3);
  const app = renderNativeTest(() => { U.toast(word, { duration: Infinity, description: word + "." }); return <U.Toaster />; }, { width: 400, height: 600 });
  root = app.root;
  app.frame(); app.frame();
  const lines = (n: number): string => nodeH(n) > 30 ? "several lines" : "one line";
  console.log('wide word:', lines(said(word)) + ",", lines(said(word + ".")));
  app.stop();
}
/** Which of two checkboxes, 4 apart, a finger or the mouse switches: `touch-target` is 24 here, so 2 more on each side. */
function fingers(): void {
  const seen: string[] = [];
  const box = (name: string, left: number): Child => <U.Checkbox style={{ position: 'absolute', left, top: 20 }} onCheckedChange={() => { seen.push(name); }} />;
  const app = renderNativeTest(() => <View style={{ position: 'relative', width: 200, height: 100 }}>{box('first', 20)}{box('second', 44)}</View>, { width: 200, height: 100 });
  app.frame();
  for (const x of [17, 18.5, 41, 43, 45, 67]) {
    seen.length = 0;
    app.touch(1, x, 30); app.frame(); app.touch(3, x, 30); app.frame();
    const finger = seen.join(' ') || 'none';
    seen.length = 0;
    app.click(x, 30); app.frame();
    console.log('at ' + x + ':', 'finger', finger + ',', 'mouse', seen.join(' ') || 'none');
  }
  app.stop();
}
const toggle = variants({
  slots: { root: 'flex', thumb: 'rounded-lg' },
  variants: { on: { true: { thumb: 'bg-primary' }, false: { thumb: 'bg-secondary' } } },
  defaultVariants: { on: true },
  compoundVariants: [{ when: { on: false }, class: { thumb: 'bg-accent' } }],
});
const child = variants({ name: 'Child', extends: 'Button', slots: { root: 'flex' } });
const Place = createContext<string>('default');
/** Recipes of the application, the reader of a context, and a theme that reaches through a portal while a word is composed. */
async function recipes(): Promise<void> {
  let renders = 0, ends = 0, read = '';
  const Probe = (): Child => { read = Place.reader()?.() ?? 'none'; return <View />; };
  const app = renderNativeTest(() => {
    renders++;
    return <View>
      <View ref={mark('compound')} class={toggle({ on: false }).thumb} />
      <View ref={mark('classes')} class={toggle({ on: false, classes: { thumb: 'bg-destructive' } }).thumb} />
      <View ref={mark('layer')} class={toggle({ on: false }, [{ slots: { thumb: cls('bg-muted') } }]).thumb} />
      <View ref={mark('extends')} class={child().root} />
      <View ref={mark('accent')} class="bg-accent" /><View ref={mark('destructive')} class="bg-destructive" />
      <View ref={mark('muted')} class="bg-muted" /><View ref={mark('primary')} class="bg-primary" />
      <Place.Provider value="inner"><Probe /></Place.Provider>
      <Input ref={mark('word')} class="h-8 w-32" onCompositionEnd={() => { ends++; }} />
      <Theme.Provider value={{ colors: { primary: { light: '#123456', dark: '#abcdef' } } }}>
        <Portal><View ref={mark('portal')} class="bg-primary/80" /></Portal>
      </Theme.Provider>
    </View>;
  }, { width: 180, height: 200 });
  app.frame();
  for (const [name, of] of [['compound', 'accent'], ['classes', 'destructive'], ['layer', 'muted'], ['extends', 'primary']] as const) console.log('recipe,', name + ':', field(name, 'bg') === field(of, 'bg') ? of : field(name, 'bg'));
  let unknown = 'ignored';
  try { toggle({}, [{ slots: { nope: cls('bg-muted') } }]); } catch { unknown = 'an error'; }
  console.log('recipe, a slot it does not have:', unknown);
  console.log('context: inside', read + ', outside', Place.reader() === undefined ? 'none' : 'some');
  const word = els.get('word') as Element & { readonly value: string }, before = node('word');
  const said = (when: string): void => console.log('theme, ' + when + ':', field('portal', 'bg').toString(16), '| renders', renders, '| the field', node('word') === before ? 'stays' : 'is new', '|', word.value, '| ended', ends);
  said('light');
  word.focus(); app.frame();
  app.ime.compose('ni'); app.frame();
  Theme.setColorScheme('dark'); await Promise.resolve(); app.frame();
  said('dark while composing');
  app.ime.commit('你'); app.frame();
  said('committed');
  app.stop();
}
text();
menu();
contextMenu();
arrows();
columns();
size();
fingers();
lists();
centred();
long();
await recipes();
words();

// Read the actual dark-theme frame with the scanner's decoder. No camera or window.
Theme.setColorScheme('dark');
const side = 116;
const qr = renderNativeTest(() => <QrCode class="w-[116px] h-[116px]" text="01234567" aria-label="Ticket" />,
  { width: side, height: side });
qr.frame();
qr.frame();
const luma = new Uint8Array(side * side);
for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) luma[y * side + x] = pixel(x, y) >>> 24;
qr.stop();
console.log('QR', await readQr(luma, side, side));
