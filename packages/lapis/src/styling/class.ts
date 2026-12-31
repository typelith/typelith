import { atCaller, cls as clsMacro } from '#macros';
/**
 * `class` values: a string, an array of them (nested), or false / null / undefined for "nothing". No object form.
 * The compiler resolves the literals at compile time; at run time the parts are joined in order and the host resolves the string
 * through the program's class table, where a later class wins over an earlier one with the same property and variants
 * (`["p-2", big && "p-4"]`). Components that accept `class` put the caller's after their own: `class={["px-4", props.class]}`.
 */
export type ClassValue = string | false | null | undefined | readonly ClassValue[];
function collect(value: ClassValue, parts: string[]): void {
  if (typeof value === 'string') { if (value.trim() !== '') parts.push(value.trim()); return; }
  if (value === false || value === null || value === undefined) return;
  for (const item of value) collect(item, parts);
}
/** The class string of a value: a plain string as written, an array's parts joined in order; nothing → undefined (no class). */
export function classText(value: ClassValue): string | undefined {
  if (value === false || value === null || value === undefined) return undefined;
  if (typeof value === 'string') return value;
  const parts: string[] = [];
  collect(value, parts);
  return parts.join(' ');
}
/**
 * A class constant: the parts in order, as one ClassValue. The identity of its arguments at run time; its point is the build: the compiler
 * (lapis-compiler) validates the string literals in `cls(…)` — and in any constant annotated `ClassValue` — like a `class=` attribute,
 * so an unknown or conflicting class fails the build instead of the first release screen. Parts that are not literals are not checked.
 */
export function cls(...parts: readonly ClassValue[]): ClassValue {
  if (atCaller) return clsMacro(...parts) as ClassValue;
  return parts;
}
