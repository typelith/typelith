import { NO_NODE } from "../../src/hir/ids.ts";
import { WorkSeg } from "../../src/hir/tree/segment.ts";
import { TypeTable } from "../../src/hir/types/types.ts";
import { createTirBuilder } from "../../src/hir/tree/ops.ts";
import { decodeTreeSeg, encodeTreeSeg } from "../../src/hir/wire/wire.ts";

/** The context of the subtype rules over one table, with what a program would add. */
export const createTableContext = (table, hooks) => ({ getType: (id) => table.getType(id), ...hooks });

// Destructuring order determines interning order. Unrequested primitive types
// must not claim IDs or change the wire image of a deliberately sparse fixture.
export function tirFixture(moduleKey) {
  const work = WorkSeg.createEmpty(moduleKey, "tir");
  let types;
  const table = () => types ??= new TypeTable();
  return {
    work,
    get tt() { return table(); },
    expanded(pos, expansion, build) {
      return work.withPosOrigin(pos, NO_NODE, () => work.withExpansion(expansion, build));
    },
    get tb() { return createTirBuilder(work); },
    get num() { return table().internNumber(); },
    get str() { return table().internString(); },
    get bool() { return table().internBoolean(); },
    get undef() { return table().internUndefined(); },
    get big() { return table().internBigInt(); },
    get voidType() { return table().internVoid(); },
  };
}

export function sealTir(work, types) {
  if (types !== undefined) work.setTypeWords(types.toWords());
  return decodeTreeSeg(encodeTreeSeg(work));
}
