// Arguments of indirect calls are always flat; rest parameters are packed by the callee's own closure adapter entry:
// same as JS also when the caller's static type and the callee's real declaration disagree about rest parameters; function value identity is unchanged (no adapter closure).
const sum = (a: number, b: number): number => a + b;
const viaRest: (...xs: number[]) => number = sum as (...xs: number[]) => number;
console.log(viaRest(1, 2), viaRest(1, 2, 3), viaRest === (sum as unknown));

const count = (...xs: number[]): number => xs.length;
const viaFixed: (a: number, b: number) => number = count;
console.log(viaFixed(1, 2), count(), count(1, 2, 3));

const pair = (...args: [number, string]): string => `${args[0]}:${args[1]}`;
const viaArr = pair as unknown as (...xs: unknown[]) => string;
console.log(pair(1, "a"), viaArr(2, "b"));

// dynamic spread: the argument buffer is flattened
const nums = [1, 2, 3, 4];
console.log(count(...nums), viaRest(...nums), sum(...([5, 6] as [number, number])));
console.log(Reflect.apply(count, undefined, [1, 2, 3]) as number, Reflect.apply(sum, undefined, [7, 8]) as number);
const mixed = (a: string, ...rest: number[]): string => a + rest.join("+");
console.log(mixed("x", ...nums), mixed("y"), (mixed as (...xs: unknown[]) => string)("z", 9));

// lib callbacks: map calls flat with (value, index, array); Number as a value takes ...args
console.log(["42", "7"].map(Number), ["1", "2"].map((s: string): number => Number(s) * 2));

// .call / .apply / .bind with rest parameters
function joinAll(this: void, ...parts: string[]): string { return parts.join("-"); }
console.log(joinAll.call(undefined, "a", "b"), joinAll.apply(undefined, ["c", "d", "e"]));
const bound = joinAll.bind(undefined, "p");
console.log(bound("q", "r"), bound());

// spread into lib methods and static functions (t5-stdbind splits by the implementation signature)
console.log(Math.max(...nums), "abc".concat(...["d", "e"]), [3, 1, 2].concat(...[[4], [5]]));

// methods: static signature and implementation disagree about rest parameters (the dispatch adapter entry packs / flattens by implementation)
interface Summer { total(...xs: number[]): number }
class Pairwise implements Summer { total(a: number, b: number): number { return a * 10 + b; } }
class Spread implements Summer { total(...xs: number[]): number { return xs.length; } }
const ss: Summer[] = [new Pairwise(), new Spread()];
for (const s of ss) console.log(s.total(1, 2), s.total(3, 4, 5), s.total(...nums));
interface Fixed { take(a: number, b: number): number }
class Rest implements Fixed { take(...xs: number[]): number { return xs.reduce((x, y) => x + y, 0); } }
const fx: Fixed = new Rest();
console.log(fx.take(1, 2));

// .bind of a private function field: an indirect call, the bind result forwards only the arguments the caller really passes
class Holder {
  #count: (a?: number, b?: number) => number = ((...xs: unknown[]): number => xs.length) as (a?: number, b?: number) => number;
  #sum = (...xs: number[]): number => xs.reduce((x, y) => x + y, 0);
  #tag: (this: Holder, ...xs: string[]) => string = function (this: Holder, ...xs: string[]): string { return this.label + xs.length; };
  label = "h";
  tags(): string {
    const t = this.#tag.bind(this);
    const u = this.#tag.bind(this, "x");
    return `${t()} ${t("a", "b")} ${u()} ${u("y")}`;
  }
  run(): string {
    const c = this.#count.bind(undefined);
    const s = this.#sum.bind(undefined, 1);
    return `${c()} ${c(5)} ${s()} ${s(2, 3)}`;
  }
}
console.log(new Holder().run(), new Holder().tags());
