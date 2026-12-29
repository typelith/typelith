// The caller supplies the same alias/interface expansion used by
// its readers. Keep arm order so values[i] selects the original reader i.
import type { LocalTypeId } from "../../../../hir/ids.ts";
import { checkUnionDisjoint, unionKind, unionLiteral } from "../../../../hir/types/subtype.gen.ts";
import { TY_OBJECT, type TypeEntry } from "../../../../hir/types/types.ts";

type Entry = (id: LocalTypeId) => TypeEntry | undefined;
export function jsonKind(entry: Entry, id: LocalTypeId): string | undefined {
  const arm = entry(id);
  return arm && unionKind(arm);
}

export function jsonDiscriminant(entry: Entry, ids: readonly LocalTypeId[]) {
  const rows: TypeEntry[] = [];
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
