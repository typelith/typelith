// Built-in namespace objects used as values: `Array.isArray(Math)`,
// `return JSON`, `let o = JSON`, `const I = Intl`. The subset resolves their members statically (`Math.floor(x)`
// -> `Math$floor(x)`, `I.NumberFormat` -> the Intl.NumberFormat class through the const alias), so the value is only an
// opaque, distinct object (typeof "object") that names itself as the built-in does (`String(Math)` is "[object Math]",
// its Symbol.toStringTag). Every lib namespace with values has one (tools/codegen/std-bindings.mjs requires it);
// Temporal's is in temporal.ts, Reflect's in reflect.ts.

class MathNamespace {
  get "@@toStringTag"(): string { return "Math"; }
  toString(): string { return "[object Math]"; }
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

export const Math$value: unknown = new MathNamespace();
export const JSON$value: unknown = new JSONNamespace();
export const Atomics$value: unknown = new AtomicsNamespace();
export const Intl$value: unknown = new IntlNamespace();
export const AsyncContext$value: unknown = new AsyncContextNamespace();

export {
  AsyncContext$value as __lib_AsyncContext,
  Atomics$value as __lib_Atomics,
  Intl$value as __lib_Intl,
  JSON$value as __lib_JSON,
  Math$value as __lib_Math,
};

// ObjectConstructor exposes static members in the subset. Its first-class value is a constructor.
class ObjectConstructor {}
export { ObjectConstructor as __lib_Object };
