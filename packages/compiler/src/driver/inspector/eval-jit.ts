// The client supplies expressions only. Only trusted compiler output crosses
// the private endpoint as code. All values come from the paused owner.
import type { RemoteHotJit } from "../codegen/backend.ts";

export interface EvalArena { base: string; size: number; page: number }
export type CompileEval = (arena: EvalArena, expression: string) => object | undefined;

/** The arguments of a call as written, split at the commas outside strings and brackets; undefined if it is not one list of them. */
export function splitArguments(text: string): string[] | undefined {
  if (text.trim() === "") return [];
  const args: string[] = [];
  let depth = 0, start = 0, quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === "\"" || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === ")") return undefined; // a nested call is no argument of this path
    else if (c === "[" || c === "{") depth++;
    else if ((c === "]" || c === "}") && --depth < 0) return undefined;
    else if (c === "," && depth === 0) { args.push(text.slice(start, i)); start = i + 1; }
  }
  if (quote || depth) return undefined;
  args.push(text.slice(start));
  return args;
}

export function evalCompiler(compile: (text: string) => Uint8Array, open: (page: number) => RemoteHotJit): CompileEval {
  return (arena, expression) => {
    if (expression.length > 4096) throw new Error("Expression too long");
    // L2: a closure or reflected method call, or a checked property store.
    // Arguments and RHS are evaluated against the read-only L1 snapshot.
    const call = /^([\w$]+)(?:\.([\w$]+))?\s*\(([^]*)\)$/.exec(expression.trim());
    const store = /^([\w$]+)\.([\w$]+)\s*=(?!=)\s*(.+)$/.exec(expression.trim());
    const written = call && !store ? splitArguments(call[3]!) : undefined;
    const match = written ? call : store;
    if (!match) return undefined;
    const receiver = match[1]!;
    const member = match[2] ?? "";
    const args = written ?? [store![3]!];
    if (args.length > 32) throw new Error("Too many arguments");
    // Specialize to the actual runtime entry ABI. No source text, names,
    // pointers or user-supplied IR are interpolated into code.
    const operands = store ? "i64 %receiver, ptr %key, i64 %value, ptr %out" :
      (member ? "i64 %receiver, ptr %key" : "ptr %closure") + `, ptr %args, i32 ${args.length}, ptr %out`;
    const bytes = compile(`define i32 @lith_eval(ptr %iso, i64 %receiver, ptr %key, ptr %args, ptr %out, ptr %target) {
      ${store ? "%value = load i64, ptr %args, align 8" : "%closure = inttoptr i64 %receiver to ptr"}
      %status = call i32 %target(ptr %iso, ${operands})
      ret i32 %status
    }`);
    const jit = open(arena.page);
    try {
      jit.beginBatch(BigInt(arena.base), BigInt(arena.size));
      jit.addObject(bytes);
      const entry = jit.lookup("lith_eval").toString();
      const segments = jit.seal().map(s => ({
        address: s.address.toString(), size: Number(s.size), protection: s.protection, content: s.content.slice(),
      }));
      return { receiver, member, args, store: !!store, entry, segments };
    } finally { jit.dispose(); }
  };
}
