// What updateContact does with a contact's numbers or addresses on macOS. A row holds more than the value the API shows
// (its label), so one whose value stays is kept, and one edited in place keeps the rest.

/** For each wanted value: the old row it comes from (none: a new one), and whether its value changes. */
export interface Kept { readonly from: number | undefined; readonly changed: boolean }

/** `undefined`: the values are the ones there are, so nothing is written. */
export function keptRows(old: readonly string[], wanted: readonly string[]): readonly Kept[] | undefined {
  if (old.length === wanted.length && old.every((value, i) => value === wanted[i])) return undefined;
  const left = old.map((_, i) => i);
  const out: Kept[] = wanted.map(value => {
    const at = left.findIndex(i => old[i] === value);
    return at < 0 ? { from: undefined, changed: true } : { from: left.splice(at, 1)[0], changed: false };
  });
  // as many gone as new: they were edited in place. Otherwise nothing tells which became which
  if (left.length !== out.filter(k => k.from === undefined).length) return out;
  return out.map(k => k.from === undefined ? { from: left.shift(), changed: true } : k);
}
