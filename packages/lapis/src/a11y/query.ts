/**
 * Queries over the semantics tree: role / name / state matching for `getByRole` and its family, label
 * and text matching, and the text snapshot (`- role "name" [states]`, like Playwright's ARIA snapshot). They see what a screen reader
 * sees: generic containers are skipped (their children move up), hidden subtrees are left out unless asked for.
 */
import type { AccessibleNode, Checked } from './tree.js';
import { collapse } from './name.js';

export type TextMatch = string | RegExp;
export interface ByRoleOptions {
  /** The accessible name: a string matches after white-space collapsing, a RegExp is tested. */
  name?: TextMatch;
  description?: TextMatch;
  /** Include hidden nodes (aria-hidden, not rendered, below a modal). Default false. */
  hidden?: boolean;
  checked?: Checked;
  pressed?: Checked;
  selected?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  /** aria-current: true matches any value, a string the exact token. */
  current?: boolean | string;
  level?: number;
  value?: { now?: number; min?: number; max?: number; text?: TextMatch };
}
export interface SnapshotOptions { hidden?: boolean }

export function matchText(match: TextMatch, text: string | null): boolean {
  if (text === null) return false;
  return typeof match === 'string' ? collapse(match) === text : match.test(text);
}
/** Nodes below `root` (itself included) in tree order, without hidden subtrees unless `hidden`. */
export function walk(records: ReadonlyMap<number, AccessibleNode>, root: number, hidden: boolean): AccessibleNode[] {
  const out: AccessibleNode[] = [];
  const visit = (id: number): void => {
    const record = records.get(id);
    if (record === undefined || record.hidden && !hidden) return;
    out.push(record);
    for (const child of record.children) visit(child);
  };
  visit(root);
  return out;
}
export function matchesRole(record: AccessibleNode, role: string, options: ByRoleOptions): boolean {
  const wanted = role === 'image' ? 'img' : role === 'none' || role === 'presentation' ? 'generic' : role;
  if (record.role !== wanted) return false;
  if (options.name !== undefined && !matchText(options.name, record.name)) return false;
  if (options.description !== undefined && !matchText(options.description, record.description)) return false;
  if (options.checked !== undefined && record.checked !== options.checked) return false;
  if (options.pressed !== undefined && (record.pressed ?? false) !== options.pressed) return false;
  if (options.selected !== undefined && (record.selected ?? false) !== options.selected) return false;
  if (options.expanded !== undefined && (record.expanded ?? false) !== options.expanded) return false;
  if (options.disabled !== undefined && record.disabled !== options.disabled) return false;
  if (options.current !== undefined) {
    if (typeof options.current === 'boolean' ? (record.current !== null) !== options.current : record.current !== options.current) return false;
  }
  if (options.level !== undefined && record.level !== options.level) return false;
  const value = options.value;
  if (value !== undefined) {
    if (value.now !== undefined && record.valueNow !== value.now) return false;
    if (value.min !== undefined && record.valueMin !== value.min) return false;
    if (value.max !== undefined && record.valueMax !== value.max) return false;
    if (value.text !== undefined && !matchText(value.text, record.value)) return false;
  }
  return true;
}
/** One line's role, name, states and value. */
export function describe(record: AccessibleNode): string {
  let line = record.role;
  if (record.name !== '') line += ' "' + record.name.split('"').join('\\"') + '"';
  const states: string[] = [];
  if (record.checked !== null) states.push(record.checked === 'mixed' ? 'mixed' : record.checked ? 'checked' : 'unchecked');
  if (record.pressed !== null) states.push(record.pressed === 'mixed' ? 'pressed=mixed' : record.pressed ? 'pressed' : 'unpressed');
  if (record.selected === true) states.push('selected');
  if (record.expanded !== null) states.push(record.expanded ? 'expanded' : 'collapsed');
  if (record.disabled) states.push('disabled');
  if (record.required) states.push('required');
  if (record.invalid) states.push('invalid');
  if (record.readonly) states.push('readonly');
  if (record.busy) states.push('busy');
  if (record.modal) states.push('modal');
  if (record.level !== null) states.push('level=' + String(record.level));
  if (record.current !== null) states.push('current=' + record.current);
  if (record.hidden) states.push('hidden');
  for (const state of states) line += ' [' + state + ']';
  if (record.role !== 'text' && record.value !== null && record.value !== '') line += ': ' + record.value;
  return line;
}
/** The snapshot of the subtree at `root`: one `- role "name" [states]` line per node a screen reader sees, children indented by two
 *  (focus is not shown: it would make snapshots depend on the last click). */
export function snapshot(records: ReadonlyMap<number, AccessibleNode>, root: number, options: SnapshotOptions = {}): string {
  const lines: string[] = [];
  const hidden = options.hidden === true;
  const visit = (id: number, depth: number, parent: AccessibleNode | null): void => {
    const record = records.get(id);
    if (record === undefined || record.hidden && !hidden) return;
    if (record.role === 'generic') { for (const child of record.children) visit(child, depth, parent); return; }
    // A static text that only repeats its parent's name (a heading's text) is not listed again.
    if (record.role === 'text' && parent !== null && parent.name === record.name && parent.children.length === 1) return;
    let indent = '';
    for (let i = 0; i < depth; i++) indent += '  ';
    lines.push(indent + '- ' + describe(record));
    for (const child of record.children) visit(child, depth + 1, record);
  };
  visit(root, 0, null);
  return lines.join('\n');
}
