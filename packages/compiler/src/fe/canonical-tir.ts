// @typelith/compiler/fe: what a checker writes about types has one form, whoever wrote it. Both clients pass every new segment through here.

import { compareLex, isSharedBuffer, NO_DEF, type AlignedBuffer8, type LocalTypeId, type Sha256Hex, type StrId } from "../hir/ids.ts";
import { Sha256 } from "../hir/shared/hash.ts";
import { DECL_CLASS, defRefIndex, isImportDefRef, type TreeSeg } from "../hir/tree/segment.ts";
import { TypeTable } from "../hir/types/types.ts";
import { decodeTreeSeg, encodeTreeSeg } from "../hir/wire/wire.ts";

/**
 * The segment of a frame with its types in canonical form (TypeTable.fromChecker). Only the words of sets change, so they are written
 * back in place; the segment is encoded again when a set lost members.
 */
export function canonicalTir(ltre: AlignedBuffer8): TreeSeg {
  const seg = decodeTreeSeg(ltre);
  const ids = new Map<string, StrId>();
  const types = TypeTable.fromChecker(seg.typeWords, (id) => {
    const text = seg.strings.get(id);
    if (!ids.has(text)) ids.set(text, id);
    return text;
  });
  types.freeze();
  const words = types.toWords({
    intern(text) {
      const id = ids.get(text);
      if (id === undefined) throw new Error(`lithEmitTir: ${seg.moduleKey}: the type table names a string outside the segment`);
      return id;
    },
  });
  let out = seg;
  if (words.length === seg.typeWords.length) seg.typeWords.set(words);
  else out = decodeTreeSeg(encodeTreeSeg(seg, isSharedBuffer(ltre.buffer), words));
  out.rememberTypes(types);
  return out;
}

/** The hash the checker gave, with the canonical keys of the types of what the module exports: of declarations, class members and re-exports */
export function declHashOf(hash: Sha256Hex, seg: TreeSeg): Sha256Hex {
  const rows: { readonly name: string; readonly type: LocalTypeId }[] = [];
  const row = (exportName: string, path: string, type: LocalTypeId): void => {
    rows.push({ name: `${exportName}\0${path}`, type });
  };
  const members = new Map<number, number[]>();
  for (let i = 0; i < seg.declCount; i++) {
    const owner = seg.getDecl(i).ownerDecl;
    if (owner < 0) continue;
    const of = members.get(owner);
    if (of === undefined) members.set(owner, [i]);
    else of.push(i);
  }
  for (let i = 0; i < seg.exportCount; i++) {
    const { exportName, targetDef } = seg.getExport(i);
    if (targetDef === NO_DEF) continue;
    const index = defRefIndex(targetDef);
    if (isImportDefRef(targetDef)) {
      row(exportName, "", seg.getImport(index).localTypeId);
      continue;
    }
    const decl = seg.getDecl(index);
    row(exportName, decl.declPath, decl.typeId);
    if (decl.kind === DECL_CLASS) for (const m of members.get(index) ?? []) row(exportName, seg.getDecl(m).declPath, seg.getDecl(m).typeId);
  }
  if (rows.length === 0) return hash;
  rows.sort((a, b) => compareLex(a.name, b.name));
  const sha = new Sha256().updateFramedUtf8(hash);
  for (const r of rows) sha.updateFramedUtf8(r.name);
  return sha.updateFramedUtf8(seg.types.canonKeysOf(rows.map((r) => r.type))).digestHex();
}

