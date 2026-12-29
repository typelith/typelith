// Logical dependencies never mention physical variants. Resolve a whole closure
// under one flavor, including dependencies of optional downstream providers.
export type ShardFlavor = "plain" | "hot" | "inspect";

export interface Slot {
  readonly always: boolean;
  readonly requires: readonly string[];
  readonly provides: readonly string[];
}

export interface Flavor {
  readonly replace: Record<string, string>;
  readonly add: string[];
}
export type Flavors = Record<ShardFlavor, Flavor>;

/** The physical slots one flavor adds: its replacements and its additions. */
export function flavorVariants(flavors: Flavors, flavor: "hot" | "inspect"): Set<string> {
  const { replace, add } = flavors[flavor];
  return new Set([...Object.keys(replace).map(slot => replace[slot]!), ...add]);
}

export function variantKeys(flavors: Flavors): Set<string> {
  return new Set([...flavorVariants(flavors, "hot"), ...flavorVariants(flavors, "inspect")]);
}

/** `needs` are module keys a slot provides; `required` are logical slots the link closure (prefix.ts linkShards) selected. */
export function selectSlots(slots: Record<string, Slot>, flavors: Flavors,
  needs: readonly string[], flavor: ShardFlavor, required: readonly string[] = []): string[] {
  const selected = new Set<string>();
  const variants = variantKeys(flavors);
  const { replace, add: added } = flavors[flavor];
  const mappedPhysical = new Map<string, string>();
  for (const key of Object.keys(slots)) {
    if (variants.has(key)) continue;
    const target = flavor === "plain" ? key : (replace[key] ?? key);
    if (!slots[target] || slots[target]!.always !== slots[key]!.always ||
        slots[target]!.provides.join("\0") !== slots[key]!.provides.join("\0") ||
        mappedPhysical.has(target) || added.includes(target)) {
      throw Error("invalid replacement " + key);
    }
    mappedPhysical.set(target, key);
  }
  if (flavor !== "plain") {
    for (const key of Object.keys(replace)) {
      if (!slots[key] || variants.has(key)) throw Error("invalid replacement " + key);
    }
  }
  function physical(key: string): string {
    if (!slots[key] || variants.has(key)) throw Error("invalid logical slot " + key);
    if (flavor === "plain") return key;
    return replace[key] ?? key;
  }
  function add(key: string): void {
    const name = physical(key);
    if (selected.has(name)) return;
    selected.add(name);
    for (const dep of slots[name]!.requires) add(dep);
  }
  for (const key of Object.keys(slots)) {
    if (variants.has(key)) continue;
    const slot = slots[physical(key)]!;
    if (slot.always || slot.provides.some(p => needs.includes(p))) add(key);
  }
  for (const key of required) add(key);
  for (const extra of added) {
    if (!slots[extra]) throw Error("missing " + extra);
    for (const key of slots[extra]!.requires) add(key);
    selected.add(extra);
  }
  return [...selected];
}
