// For test fixtures: hand-written class members in SEC_DECLS need ownerDecl (the declIndex of their DECL_CLASS in this section). Fixtures find the class by its
// declaration path (only tests look up by path; compiler sources never split or join declaration paths).
import { DECL_CLASS } from "../../src/hir/tree/segment.ts";

/** declIndex of the DECL_CLASS with declaration path classPath in section seg; throws when absent (the fixture is wrong). */
export function ownerOf(seg, classPath) {
  for (let i = 0; i < seg.declCount; i++) {
    const d = seg.getDecl(i);
    if (d.kind === DECL_CLASS && d.declPath === classPath) return i;
  }
  throw new Error(`test fixture: no DECL_CLASS ${classPath} before its member`);
}
