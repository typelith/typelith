// The one memory layout of a metadata struct: win32-data.ts (offsets a caller marshals by) and winmd-lower.ts (the COM /
// WinRT dispatch table) size its fields their own way and place them here.
import { FD, type Field, type TypeDef } from "./winmd-read.ts";

const LAYOUT_MASK = 0x18, EXPLICIT = 0x10; // TypeAttributes (ECMA-335 II.23.1.15)

export interface Layout<F> {
  readonly size: number;
  readonly align: number;
  readonly fields: ReadonlyArray<{ readonly field: Field; readonly offset: number; readonly value: F }>;
  /** Two fields share bytes (a union). */
  readonly overlaps: boolean;
}

/** Places the instance fields of `def`, each sized by `sized`; `refuse` throws the caller's error. */
export function layoutOf<F extends { readonly size: number; readonly align: number }>(def: TypeDef, sized: (f: Field) => F, refuse: (why: string) => never): Layout<F> {
  const explicit = (def.flags & LAYOUT_MASK) === EXPLICIT;
  const pack = def.classLayout?.pack || Infinity; // 0: the platform's default, natural alignment
  const fields: Array<{ field: Field; offset: number; value: F }> = [];
  let at = 0, end = 0, align = 1;
  for (const field of def.fields) {
    if (field.flags & FD.STATIC) continue;
    const value = sized(field);
    const a = Math.min(value.align, pack);
    if (explicit && field.offset === undefined) refuse(`${def.name}.${field.name}: an explicit layout without a field offset`);
    const offset = explicit ? field.offset! : Math.ceil(at / a) * a;
    fields.push({ field, offset, value });
    at = offset + value.size;
    end = Math.max(end, at);
    align = Math.max(align, a);
  }
  const byOffset = [...fields].sort((x, y) => x.offset - y.offset);
  return {
    size: Math.max(Math.ceil(end / align) * align, def.classLayout?.size ?? 0), align, fields,
    overlaps: byOffset.some((f, i) => i > 0 && byOffset[i - 1]!.offset + byOffset[i - 1]!.value.size > f.offset),
  };
}
