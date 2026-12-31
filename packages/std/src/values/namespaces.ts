// Built-in namespace objects used as values: `Array.isArray(Math)`,
// `return JSON`, `f(Math)` with a parameter of type `Math`, `const I = Intl`. The compiler resolves a member of the global itself statically (`Math.floor(x)`
// -> `Math$floor(x)`, `I.NumberFormat` -> the Intl.NumberFormat class through the const alias). Through any other expression the object
// is asked at run time. The compiler gives the object the functions that are bound under its path, so they are the same as those of the global
// (stdObjectMembersOf; a program keeps those whose names it reads this way). Intl and AsyncContext have only classes, which the object does not carry.
// The object names itself as the built-in does (`String(Math)` is "[object Math]", its Symbol.toStringTag). Every lib namespace with
// values has one (tools/codegen/std-bindings.mjs requires it); Temporal's is in temporal.ts, Reflect's in reflect.ts.

import { nonEnumerable } from "lith:internal:core";
import { Math$E, Math$LN10, Math$LN2, Math$LOG10E, Math$LOG2E, Math$PI, Math$SQRT1_2, Math$SQRT2 } from "../numbers/math.js";

class MathNamespace {
  get "@@toStringTag"(): string { return "Math"; }
  toString(): string { return "[object Math]"; }
  @nonEnumerable get E(): number { return Math$E; }
  @nonEnumerable get LN10(): number { return Math$LN10; }
  @nonEnumerable get LN2(): number { return Math$LN2; }
  @nonEnumerable get LOG10E(): number { return Math$LOG10E; }
  @nonEnumerable get LOG2E(): number { return Math$LOG2E; }
  @nonEnumerable get PI(): number { return Math$PI; }
  @nonEnumerable get SQRT1_2(): number { return Math$SQRT1_2; }
  @nonEnumerable get SQRT2(): number { return Math$SQRT2; }
}
class JSONNamespace {
  get "@@toStringTag"(): string { return "JSON"; }
  toString(): string { return "[object JSON]"; }
}
class AtomicsNamespace {
  get "@@toStringTag"(): string { return "Atomics"; }
  toString(): string { return "[object Atomics]"; }
}
class IntlNamespace {
  get "@@toStringTag"(): string { return "Intl"; }
  toString(): string { return "[object Intl]"; }
}
class AsyncContextNamespace {
  get "@@toStringTag"(): string { return "AsyncContext"; }
  toString(): string { return "[object AsyncContext]"; }
}

export const Math$value: MathNamespace = new MathNamespace();
export const JSON$value: JSONNamespace = new JSONNamespace();
export const Atomics$value: AtomicsNamespace = new AtomicsNamespace();
export const Intl$value: IntlNamespace = new IntlNamespace();
export const AsyncContext$value: AsyncContextNamespace = new AsyncContextNamespace();

export {
  AsyncContext$value as __lib_AsyncContext,
  Atomics$value as __lib_Atomics,
  Intl$value as __lib_Intl,
  JSON$value as __lib_JSON,
  Math$value as __lib_Math,
};
