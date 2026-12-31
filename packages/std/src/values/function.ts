import { reflectFunctionLength, reflectFunctionName, reflectFunctionSetBound } from "lith:internal:runtime";
// Function.prototype.name / length (packages/std/lib.d.ts `Function`), bound as `f.name` -> `Function$name(f)`: the
// runtime reads the closure's type row (FunctionInfo, S1: O(1), no table in the program root). The binding checks that
// self is a closure.

export function Function$name(self: unknown): string {
  return reflectFunctionName(self as () => unknown);
}

export function Function$length(self: unknown): number {
  return reflectFunctionLength(self as () => unknown);
}

/**
 * `Function.prototype.bind` (the front end lowers `f.bind(r, a..)` to an arrow, t5-calls-bind.ts, and calls this with it): the
 * bound function's own `length` is `max(0, target.length - boundArgs.length)` and its own `name` is `"bound " + target.name`, both
 * read from the target now (ECMA-262 Function.prototype.bind steps 5-10: SetFunctionLength, SetFunctionName with the prefix "bound").
 * `count` is the number of statically known bound arguments, `spread` the dynamic tail (`f.bind(r, ...xs)`).
 */
export function __rt_boundFunction<T>(bound: T, target: unknown, count: number, spread?: unknown[]): T {
  const boundArgs = spread === undefined ? count : count + spread.length;
  const length = reflectFunctionLength(target as () => unknown);
  reflectFunctionSetBound(bound as () => unknown, "length", length > boundArgs ? length - boundArgs : 0);
  reflectFunctionSetBound(bound as () => unknown, "name", "bound " + reflectFunctionName(target as () => unknown));
  return bound;
}

export {
  Function$length as __lib_get_Function$prototype$length,
  Function$name as __lib_get_Function$prototype$name,
};
