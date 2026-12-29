// Call evaluation order (ECMA-262 EvaluateCall / EvaluatePropertyAccessWithExpressionKey / ArgumentListEvaluation):
// the member base before the computed key, the key before the arguments, a getter that yields the callee before thisArg and
// the arguments, spread elements iterated in place among the other arguments, and an optional chain that short-circuits
// before any argument runs. Each step logs.
let log = "";
function t<T>(s: string, v: T): T { log += s + " "; return v; }
function* gen(tag: string): Generator<number> { log += `${tag}.next1 `; yield 1; log += `${tag}.next2 `; yield 2; log += `${tag}.done `; }
function sum(...xs: number[]): number { log += `sum(${xs.join(",")}) `; return xs.reduce((s, x) => s + x, 0); }

class Holder {
  readonly tag: string;
  constructor(tag: string) { this.tag = tag; }
  m(a: number, b: number): number { log += `${this.tag}.m(${a},${b}) `; return a + b; }
  get fn(): (x: number) => number { log += `${this.tag}.getFn `; return (x: number): number => { log += `fn(${x}) `; return x * 2; }; }
}
const table: Record<string, (x: number) => number> = { dbl: (x: number): number => { log += `dbl(${x}) `; return x * 2; } };

// member base, then key, then arguments
console.log(t("base", new Holder("h")).m(t("a", 1), t("b", 2)), log); log = "";
console.log(t("tbl", table)[t("key", "dbl")]!(t("arg", 3)), log); log = "";
// a getter yielding the callee runs before thisArg and the arguments of .call / .apply
const h = new Holder("g");
console.log(h.fn.call(t("this", undefined), t("x", 4)), log); log = "";
console.log(h.fn.apply(t("this", undefined), t("args", [5] as [number])), log); log = "";
// spread elements iterate in place, between the plain arguments
console.log(sum(t("p0", 10), ...gen("A"), t("p1", 20), ...gen("B")), log); log = "";
console.log(sum.call(undefined, t("q0", 1), ...gen("C")), log); log = "";
console.log(sum.apply(t("this", undefined), [...gen("D"), t("r", 3)] as number[]), log); log = "";
// optional chains short-circuit before any argument; a present callee still reads before the arguments
function opt<T>(v: T | undefined): T | undefined { return v; }
const none = opt<Holder>(undefined);
const some = opt(new Holder("s"));
console.log(none?.m(t("na", 1), t("nb", 2)), log); log = "";
console.log(some?.m(t("sa", 1), t("sb", 2)), log); log = "";
const maybeFn = opt<(x: number) => number>(undefined);
console.log(maybeFn?.(t("mx", 1)), log); log = "";
console.log(t("opt", table as Record<string, ((x: number) => number) | undefined>)[t("k", "missing")]?.(t("never", 1)), log); log = "";
console.log(none?.fn.call(t("never-this", undefined), t("never-x", 1)), log); log = "";
console.log(some?.fn.call(t("this2", undefined), t("x2", 6)), log); log = "";
