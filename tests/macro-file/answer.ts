import { TK_CALL, defineMacro } from "@typelith/compiler/macro-sdk";

/** The number of arguments, known when compiling. */
export const count = defineMacro<(...values: readonly unknown[]) => number>(ctx => {
  const { reader, editor, site } = ctx;
  const n = reader.readCallArgs(reader.at(site, TK_CALL)).length;
  editor.replaceNode(site, editor.litNum(reader.typeOf(site), n));
});
/** 100 more than `count`. */
export const total = defineMacro<(...values: readonly unknown[]) => number>(ctx => {
  const { reader, editor, site } = ctx;
  editor.replaceNode(site, editor.litNum(reader.typeOf(site), 100 + reader.readCallArgs(reader.at(site, TK_CALL)).length));
});
/** A type that a macro file exports is no macro. */
export interface Counted { readonly count: number }
