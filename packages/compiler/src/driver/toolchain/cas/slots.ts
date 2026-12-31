export interface Slot {
  readonly always: boolean;
  readonly requires: readonly string[];
  readonly provides: readonly string[];
}

/** The shards a program starts from, with what they require: those that every program links, those that provide one of the module keys
 * `needs`, and `required`, which the link closure (prefix.ts linkShards) selected. */
export function selectSlots(slots: Record<string, Slot>, needs: readonly string[], required: readonly string[] = []): string[] {
  const selected = new Set<string>();
  function add(key: string): void {
    if (selected.has(key)) return;
    const slot = slots[key];
    if (!slot) throw Error("invalid slot " + key);
    selected.add(key);
    for (const dep of slot.requires) add(dep);
  }
  for (const key of Object.keys(slots)) if (slots[key]!.always || slots[key]!.provides.some(p => needs.includes(p))) add(key);
  for (const key of required) add(key);
  return [...selected];
}
