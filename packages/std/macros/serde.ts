// The macros of lith:serde (packages/std/src/lith/serde-api.ts) and of the typed calls of JSON (packages/std/src/serialization/json.ts).
import {
  HK_OBJECT_LIT, HK_OBJ_PROP, NO_NODE, TK_CALL, TK_SPREAD, TY_UNKNOWN, defineMacro,
  type ExprId, type LocalTypeId, type TirMacroContext,
} from "@typelith/compiler/macro-sdk";
import { ALL, demandOf } from "./serde/demand.ts";
import { createExpander } from "./serde/expand.ts";
import { Unsupported, callOf } from "./serde/options.ts";

/** Runs `expand` with the arguments of the call; a type or option without a code is an error at the call. */
function specialize(ctx: TirMacroContext, what: string, expand: (args: readonly ExprId[]) => ExprId | undefined): void {
  const { reader, editor } = ctx, site = reader.at(ctx.site, TK_CALL), args = reader.readCallArgs(site);
  try {
    editor.withOrigin(site, () => {
      const made = expand(args);
      if (made !== undefined) editor.replaceNode(site, made);
    });
  } catch (error) {
    if (!(error instanceof Unsupported)) throw error;
    ctx.reportError(site, what + ": " + error.message, "TSS0016");
  }
}
const typeArg = (ctx: TirMacroContext): LocalTypeId | undefined => ctx.reader.readCallTypeArgs(ctx.reader.at(ctx.site, TK_CALL))[0];

function operation(ctx: TirMacroContext, op: string): void {
  specialize(ctx, "serde", () => {
    const { reader } = ctx, { type, format, value, options } = callOf(reader, ctx.site, op), x = createExpander(ctx);
    return x.specialize(type, format, options === undefined ? x.empty : x.optionsAt(options), op, value, reader.typeOf(ctx.site), op === "codec" ? demandOf(reader, ctx.site) : ALL);
  });
}

export const decode = defineMacro<(format: unknown, input: unknown, options?: unknown) => unknown>(ctx => { operation(ctx, "decode"); });
export const safeDecode = defineMacro<(format: unknown, input: unknown, options?: unknown) => unknown>(ctx => { operation(ctx, "safeDecode"); });
export const encode = defineMacro<(format: unknown, value: unknown, options?: unknown) => unknown>(ctx => { operation(ctx, "encode"); });
export const codec = defineMacro<(format: unknown, options?: unknown) => unknown>(ctx => { operation(ctx, "codec"); });

// `JSON.parse` and `JSON.stringify` are functions with an implementation: a call that is left as it is runs that.
export const parse = defineMacro<<T>(text: string, reviver?: unknown) => T>(ctx => {
  specialize(ctx, "JSON reader", args => {
    const type = typeArg(ctx), x = createExpander(ctx);
    if (args.length !== 1 || ctx.reader.is(args[0]!, TK_SPREAD) || type === undefined || ctx.types.getType(ctx.types.unaliased(type))?.tag === TY_UNKNOWN || x.plan.generic(type)) return undefined;
    return x.specialize(type, NO_NODE as unknown as ExprId, x.empty, "decode", args[0]!, ctx.reader.typeOf(ctx.site), ALL);
  });
});
export const stringify = defineMacro<(value: unknown, replacer?: unknown, space?: unknown) => string>(ctx => {
  specialize(ctx, "JSON writer", args => {
    const { reader } = ctx, value = args[0], x = createExpander(ctx);
    // Only a literal is known to have no more properties than its type, and no toJSON.
    const props = value !== undefined && args.length === 1 && reader.is(value, HK_OBJECT_LIT) ? reader.readObjectProps(value) : undefined;
    const isExact = props !== undefined && x.plan.staticObject(reader.typeOf(value!), props.length, i => reader.is(props[i]!, HK_OBJ_PROP) ? reader.readObjProp(props[i]!).key : undefined);
    return isExact ? x.specialize(reader.typeOf(value!), NO_NODE as unknown as ExprId, x.empty, "encode", value!, reader.typeOf(ctx.site), ALL) : undefined;
  });
});
