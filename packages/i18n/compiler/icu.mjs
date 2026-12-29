import { lowerMessage } from '../src/lower.ts';
export * from '../src/icu.ts';

// ---- Code generation: the TS text spelling of src/lower.ts ----

/**
 * Slots: the message function signature is always (s: readonly string[], n: readonly number[]) => string (so one table holds every message in the native subset).
 * slots = { s: Map<name, index>, n: Map<name, index> }: text / select values go in s, plural / number / date values in n (dates in milliseconds).
 * A plural with category branches first computes the category into a local p<k> (locals).
 */
export function compileMessage(nodes, locale, slots) {
  const locals = [];
  const lit = (v) => JSON.stringify(v);
  const value = (i) => `n[${i}]!`;
  const pluralValue = (i, offset) => (offset ? `(${value(i)} - ${offset})` : value(i));
  const body = lowerMessage({
    str: lit,
    pound: (loc, i, offset) => `__f.formatNumber(${lit(loc)}, ${pluralValue(i, offset)}, "")`,
    textSlot: (i) => `s[${i}]!`,
    format: (kind, loc, i, style) => `__f.${kind === 'date' ? 'formatDate' : 'formatNumber'}(${lit(loc)}, ${value(i)}, ${lit(style)})`,
    pluralCategory: (p) => { locals.push(`const p${p.local} = __f.pluralCategory(${lit(p.locale)}, ${value(p.index)}${p.offset ? ' - ' + p.offset : ''}, ${p.ordinal});`); },
    textIs: (i, key) => `s[${i}]! === ${lit(key)}`,
    numberIs: (i, v) => `${value(i)} === ${v}`,
    categoryIs: (p, key) => `p${p.local} === ${lit(key)}`,
    cond: (test, then, otherwise) => `(${test} ? ${then} : ${otherwise})`,
    group: (x) => '(' + x + ')',
    concat: (parts) => (parts.length === 0 ? '""' : parts.join(' + ')),
  }, nodes, locale, slots.s, slots.n);
  return { locals, body };
}
