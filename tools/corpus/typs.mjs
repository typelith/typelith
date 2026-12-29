import { SectionDirectory, readSectionHeader } from "../../packages/compiler/src/hir/wire/section-wire.ts";
import { LTRE_MAGIC_U32, LTRE_MAJOR, LTRE_MINOR, SEC_TYPES, SEC_STRINGS, viewUint8 } from "../../packages/compiler/src/hir/ids.ts";

// Use the original LTRE section, including Go string IDs. toWords() would
// re-encode the decoded entries with a different embedded string table.
export function rawTypes(seg) {
  const buf = seg.backing();
  const dv = readSectionHeader(buf, "LTRE", LTRE_MAGIC_U32, LTRE_MAJOR, LTRE_MINOR);
  const count = dv.getUint32(24, true);
  const directory = new SectionDirectory(dv, "LTRE", count);
  let bytes, strings;
  for (let i = 0; i < count; i++) {
    const { secId, secOff, secLen } = directory.read(i);
    if (secId === SEC_TYPES) bytes = viewUint8(buf, secOff, secLen);
    if (secId === SEC_STRINGS) strings = viewUint8(buf, secOff, secLen);
  }
  if (!bytes || !strings) throw Error("missing SEC_TYPES or SEC_STRINGS");
  return { bytes, strings };
}

// A filtered run must still exercise a bidirectional pair. An unfiltered
// corpus should cover many more than the primitive types of a single module.
export function hasTypsCoverage(pairs, exact, filtered) {
  const minimum = filtered ? 1 : 10000;
  return pairs >= minimum && exact > 0 && exact <= pairs;
}
