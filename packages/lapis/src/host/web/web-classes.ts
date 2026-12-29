/**
 * The web side of the class pipeline. The compiler (lapis-compiler `ctx.webModule()`) registers, for every class of the
 * program, its atomic classes as [conflict key, atom class, …]; the atoms' rules are in the one stylesheet `ctx.cssModule()` writes.
 * A class string resolves left to right: an atom replaces an earlier one with the same key (same property and variants), so the later
 * class wins and the element carries only non-conflicting atoms. Without a registered table (hand-written CSS) strings pass through.
 *
 * A class outside the table (same as native): development warns once per distinct name and ignores it; release
 * (production) throws. `webModule({ dev })` chooses; its default follows the bundler's production flag (`NODE_ENV=production`).
 */
import { checkCompositorFns } from '../../motion/values.js';
import { evalIr } from '../../motion/vm.js';
export type WebClassTable = Readonly<Record<string, readonly (number | string)[]>>;
let table: WebClassTable | undefined;
let development = true;
interface WebClassStyle { name: string; bounce?: number }
const cache = new Map<string, WebClassStyle>();
type EasingTable = Readonly<Record<string, number | 'css'>>;
let easing: EasingTable = {};
const warned = new Set<string>();
/** Generated code calls this once before rendering. `dev` (default): an unknown class warns once and is ignored; otherwise it throws. */
export function registerWebClasses(classes: WebClassTable | undefined, dev = true, modes: EasingTable = {}): void {
  easing = modes;
  table = classes; development = dev; cache.clear(); warned.clear();
  // in dev builds derived values also run the ir (TS reference interpreter) and warn when it differs from fn; production builds call only fn
  checkCompositorFns(dev ? evalIr : null);
}
/** Test hosts (`renderTest(…, { strictClasses: true })`): every class of the string must be in the registered table, in any mode. */
export function assertWebClasses(text: string): void {
  if (table === undefined) throw new Error("lapis: strictClasses needs the class table: import the compiler's collections module (virtual:lapisui/styles) or call registerWebClasses");
  for (const token of text.split(/\s+/)) {
    if (token !== '' && !Object.hasOwn(table, token)) throw new Error("lapis: unknown class '" + token + "' (not a supported class, or not in any string literal of the program)");
  }
}
/** Whether a class table is registered (strictClasses fails early without one). */
export function hasWebClasses(): boolean { return table !== undefined; }
/** The atoms the class `name` may be on an element: alone and with variants. */
export function webAtoms(name: string): string[] {
  const atoms = new Set<string>();
  for (const token in table) if (token === name || token.endsWith(':' + name)) for (let i = 1; i < table[token]!.length; i += 2) atoms.add(table[token]![i] as string);
  return [...atoms];
}
/** Resolve the class name and timing from the same surviving atoms. */
export function webClassStyle(text: string): WebClassStyle {
  if (table === undefined) return { name:text };
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  const atoms = new Map<number, string>();
  for (const token of text.split(/\s+/)) {
    if (token === '') continue;
    const entry = Object.hasOwn(table, token) ? table[token] : undefined;
    if (entry === undefined) {
      if (!development) throw new Error("lapis: unknown class '" + token + "' (not a supported class, or not in any string literal of the program)");
      if (!warned.has(token)) {
        warned.add(token);
        console.warn("lapis: unknown class '" + token + "' ignored (not a supported class, or not in any string literal of the program)");
      }
      continue;
    }
    for (let i = 0; i < entry.length; i += 2) { const key = entry[i] as number; atoms.delete(key); atoms.set(key, entry[i + 1] as string); }
  }
  const result: WebClassStyle = { name:[...atoms.values()].join(' ') };
  for (const atom of atoms.values()) {
    const mode = easing[atom];
    if (mode === 'css') { delete result.bounce; break; }
    if (typeof mode === 'number') result.bounce = mode;
  }
  cache.set(text, result);
  return result;
}
