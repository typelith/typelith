// The caller supplies the same alias/interface expansion used by
// its readers. Keep arm order so values[i] selects the original reader i.
import { MACH_I64, TY_MACHINE, TY_OBJECT, type LocalTypeId, type TypeEntry } from "@typelith/compiler/macro-sdk";
import { checkUnionDisjoint, unionKind, unionLiteral } from "@typelith/compiler/unions";

type Entry = (id: LocalTypeId) => TypeEntry<LocalTypeId> | undefined;
export function jsonKind(entry: Entry, id: LocalTypeId): string | undefined {
  const arm = entry(id);
  // The numbers of lith:scalar
  if (arm?.tag === TY_MACHINE && arm.machine !== MACH_I64) return "number";
  return arm && unionKind(arm);
}

export function jsonDiscriminant(entry: Entry, ids: readonly LocalTypeId[]) {
  const rows: TypeEntry<LocalTypeId>[] = [];
  for (const id of ids) {
    const row = entry(id);
    if (!row) return undefined;
    rows.push(row);
  }
  const first = rows[0];
  if (!first) return undefined;
  const candidates = first.tag === TY_OBJECT ? first.members.map(m => m.name) : [undefined];
  for (const field of candidates) {
    if (!checkUnionDisjoint(entry, rows, true, field)) continue;
    const values = rows.map(row => unionLiteral(entry, field, row)!.value);
    return { field, values };
  }
  return undefined;
}
