/**
 * The rule tables of the accessibility design: ARIA role → AccessKit role, which roles take their name from
 * their content, which have presentational children, the implicit live settings, and which roles are checkable.
 * Roles in the semantics tree use the ARIA names, plus four for things ARIA has no role for: `window` (the root), `text` (static
 * text, AccessKit `Label`), `scrollview` (`Scroll`, AccessKit `ScrollView`) and `generic` (filtered out like AccessKit's
 * `GenericContainer`; `none` / `presentation` map to it).
 */
import type { SemanticsSource } from './source.js';
import { collapse } from './name.js';
import { GLOBAL_ARIA, flatText, inlineSpan, memoOf, runFrom, tokens } from './inline.js';
export { GLOBAL_ARIA } from './inline.js';

/** ARIA role → AccessKit `Role` variant (accesskit 0.25.2), what the native hosts send (A1). */
const PLATFORM: ReadonlyMap<string, string> = new Map<string, string>([
  ['window', 'Window'], ['text', 'Label'], ['scrollview', 'ScrollView'], ['generic', 'GenericContainer'],
  ['button', 'Button'], ['checkbox', 'CheckBox'], ['switch', 'Switch'], ['radio', 'RadioButton'], ['radiogroup', 'RadioGroup'],
  ['tab', 'Tab'], ['tablist', 'TabList'], ['tabpanel', 'TabPanel'], ['dialog', 'Dialog'], ['alertdialog', 'AlertDialog'],
  ['alert', 'Alert'], ['status', 'Status'], ['log', 'Log'], ['timer', 'Timer'], ['marquee', 'Marquee'],
  ['menu', 'Menu'], ['menubar', 'MenuBar'], ['menuitem', 'MenuItem'], ['menuitemcheckbox', 'MenuItemCheckBox'], ['menuitemradio', 'MenuItemRadio'],
  ['separator', 'Splitter'], ['group', 'Group'], ['region', 'Region'], ['tooltip', 'Tooltip'], ['toolbar', 'Toolbar'],
  ['heading', 'Heading'], ['link', 'Link'], ['img', 'Image'], ['image', 'Image'], ['list', 'List'], ['listitem', 'ListItem'],
  ['listbox', 'ListBox'], ['option', 'ListBoxOption'], ['combobox', 'ComboBox'], ['textbox', 'TextInput'], ['searchbox', 'SearchInput'],
  ['spinbutton', 'SpinButton'], ['slider', 'Slider'], ['progressbar', 'ProgressIndicator'], ['meter', 'Meter'], ['scrollbar', 'ScrollBar'],
  ['tree', 'Tree'], ['treeitem', 'TreeItem'], ['treegrid', 'TreeGrid'], ['grid', 'Grid'], ['gridcell', 'GridCell'], ['row', 'Row'],
  ['rowgroup', 'RowGroup'], ['table', 'Table'], ['cell', 'Cell'], ['columnheader', 'ColumnHeader'], ['rowheader', 'RowHeader'],
  ['navigation', 'Navigation'], ['main', 'Main'], ['banner', 'Banner'], ['contentinfo', 'ContentInfo'], ['complementary', 'Complementary'],
  ['form', 'Form'], ['search', 'Search'], ['article', 'Article'], ['feed', 'Feed'], ['figure', 'Figure'], ['note', 'Note'],
  ['document', 'Document'], ['application', 'Application'], ['paragraph', 'Paragraph'], ['blockquote', 'Blockquote'], ['code', 'Code'],
  ['definition', 'Definition'], ['term', 'Term'], ['caption', 'Caption'], ['mark', 'Mark'], ['strong', 'Strong'], ['emphasis', 'Emphasis'],
  ['time', 'Time'], ['math', 'Math'], ['deletion', 'ContentDeletion'], ['insertion', 'ContentInsertion'],
]);
/** The AccessKit role for a tree role; `input` refines text boxes by the Input `type` (password, email, number). */
export function platformRole(role: string, inputType: string | null, multiline: boolean): string {
  if (role === 'textbox') return multiline ? 'MultilineTextInput' : inputType === 'password' ? 'PasswordInput' : inputType === 'email' ? 'EmailInput' : 'TextInput';
  if (role === 'spinbutton' && inputType === 'number') return 'NumberInput';
  return PLATFORM.get(role) ?? 'GenericContainer';
}
/** A role written in `role` that the tree knows (anything else falls back to the element's implicit role). */
export function knownRole(role: string): boolean { return PLATFORM.has(role) && role !== 'window' && role !== 'text' && role !== 'scrollview' || role === 'none' || role === 'presentation'; }

/** Roles named from their content. */
const NAME_FROM_CONTENT: ReadonlySet<string> = new Set<string>(['button', 'checkbox', 'switch', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'link', 'heading', 'option', 'treeitem', 'cell', 'gridcell', 'row', 'columnheader', 'rowheader', 'tooltip']);
export function nameFromContent(role: string): boolean { return NAME_FROM_CONTENT.has(role); }
/** Roles whose children are presentational (their text is in the name; the subtree is not sent). */
const PRESENTATIONAL_CHILDREN: ReadonlySet<string> = new Set<string>(['button', 'checkbox', 'switch', 'radio', 'tab', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'img', 'image', 'separator', 'slider', 'progressbar', 'scrollbar', 'option', 'textbox', 'searchbox', 'spinbutton', 'meter']);
export function presentationalChildren(role: string): boolean { return PRESENTATIONAL_CHILDREN.has(role); }
/** Roles with a checked state (aria-checked; unchecked when absent). */
const CHECKABLE: ReadonlySet<string> = new Set<string>(['checkbox', 'switch', 'radio', 'menuitemcheckbox', 'menuitemradio']);
export function checkable(role: string): boolean { return CHECKABLE.has(role); }
/** Roles activated by a Click action (AXPress). */
const CLICKABLE: ReadonlySet<string> = new Set<string>(['button', 'checkbox', 'switch', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'link', 'option', 'treeitem', 'combobox']);
export function clickable(role: string): boolean { return CLICKABLE.has(role); }
/** Roles that make an element a button for the keyboard (in the Tab order by default, Enter / Space activate it): the clickable roles
 *  except link (Enter only, its own focus rules) and combobox (a text entry). The native and Web hosts both use this rule. */
export function activates(role: string): boolean { return role !== 'link' && role !== 'combobox' && clickable(role); }
/** Text entry roles: Click focuses them, SetValue edits them. */
export function textEntry(role: string): boolean { return role === 'textbox' || role === 'searchbox' || role === 'spinbutton' || role === 'combobox'; }
/** Roles with Increment / Decrement (synthesized arrow keys). */
export function ranged(role: string): boolean { return role === 'slider' || role === 'spinbutton' || role === 'scrollbar'; }
/** Implicit live settings: politeness and atomic of role="alert" / "status" / "log" / "timer" / "marquee". */
export function implicitLive(role: string): string | null {
  return role === 'alert' ? 'assertive' : role === 'status' || role === 'log' ? 'polite' : role === 'timer' || role === 'marquee' ? 'off' : null;
}
export function implicitAtomic(role: string): boolean { return role === 'alert' || role === 'status'; }

/** A `Text` whose content is all text is itself the static text — text nodes, `<Break/>` and transparent spans ( *  styled spans do not cut a sentence apart); an empty one is a plain container. */
export function textLeaf(src: SemanticsSource, node: number): boolean {
  if (src.kind(node) !== 'text' || !flatText(src, node)) return false;
  return collapse(runFrom(src, tokens(src, node), 0)) !== '';
}
function implicitRole(src: SemanticsSource, node: number, kind: string): string {
  if (kind === 'root') return 'window';
  // A <Path> is an image (named by aria-label) or decoration
  if (kind === 'image' || kind === 'icon' || kind === 'path' || kind === 'svg' || kind.startsWith('svg:')) return 'img';
  if (kind === 'textarea') return 'textbox';
  if (kind === 'input') { const type = src.attr(node, 'type'); return type === 'search' ? 'searchbox' : type === 'number' ? 'spinbutton' : 'textbox'; }
  if (kind === 'scroll') return 'scrollview';
  if (kind === 'text' && textLeaf(src, node)) return 'text';
  if (kind === 'link') return 'link';
  // A paragraph (an outermost Text) with links, interactive spans or inline components is a Paragraph node
  if (kind === 'text' && !inlineSpan(src, node) && tokens(src, node).some(t => t.kind === 'element')) return 'paragraph';
  return 'generic';
}
/** The tree role of an element: a known written `role`, else the element's implicit role; role="none" / "presentation"
 *  become `generic` unless the element is focusable or has a global aria-* (then the implicit role stays). Text nodes are `text`. */
export function resolveRole(src: SemanticsSource, node: number): string {
  const memo = memoOf(src), known = memo?.roles.get(node);
  if (known !== undefined) return known;
  const role = readRole(src, node);
  memo?.roles.set(node, role);
  return role;
}
function readRole(src: SemanticsSource, node: number): string {
  const kind = src.kind(node);
  if (kind === '#text') return 'text';
  const implicit = implicitRole(src, node, kind);
  if (kind === 'root') return implicit;
  const written = collapse(src.attr(node, 'role') ?? '');
  if (written === '' || !knownRole(written)) return implicit;
  if (written === 'none' || written === 'presentation') {
    if (src.focusable(node)) return implicit;
    for (const name of GLOBAL_ARIA) if (src.attr(node, name) !== null) return implicit;
    return 'generic';
  }
  return written === 'image' ? 'img' : written;
}

/** Enter activates on press. Space holds active state until release on the same target. */
export function activationKey(key: string, down: boolean, armed: boolean): 'arm' | 'click' | undefined {
  if (key === 'Enter' && down) return 'click';
  if (key === ' ') return down ? 'arm' : armed ? 'click' : undefined;
  return undefined;
}
