// Keys are allocation identities until the program root assigns runtime tids.
// Only positive construction evidence may close a selector. Reflection and
// unknown producers contribute Open, which absorbs every other site.
export type AccessKind = "Get" | "Set" | "Call" | "MethodValue" | "HasOwn";
export type ProvenReceiverDemand = { readonly kind: "Open" } |
  { readonly kind: "Closed"; readonly keys: readonly string[] };
export const OPEN_RECEIVERS: ProvenReceiverDemand = { kind: "Open" };

export function joinReceivers(a: ProvenReceiverDemand | undefined, b: ProvenReceiverDemand): ProvenReceiverDemand {
  if (a === undefined) return b;
  if (a.kind === "Open" || b.kind === "Open") return OPEN_RECEIVERS;
  return { kind: "Closed", keys: [...new Set([...a.keys, ...b.keys])] };
}

export class SelectorDemands {
  private readonly byKind = new Map<AccessKind, Map<string, ProvenReceiverDemand>>();

  add(key: string, access: AccessKind, demand: ProvenReceiverDemand = OPEN_RECEIVERS): void {
    let row = this.byKind.get(access);
    if (row === undefined) this.byKind.set(access, row = new Map());
    row.set(key, joinReceivers(row.get(key), demand));
  }

  get(key: string, access: AccessKind): ProvenReceiverDemand | undefined {
    return this.byKind.get(access)?.get(key);
  }

  selects(key: string, access: AccessKind, receiver: string): boolean {
    const demand = this.get(key, access);
    return demand !== undefined && (demand.kind === "Open" || demand.keys.includes(receiver));
  }
}
