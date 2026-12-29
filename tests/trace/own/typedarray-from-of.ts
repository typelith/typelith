// Uint8Array / Int8Array .from and .of (ECMA-262 %TypedArray%.from / of): iterable sources are
// collected completely before construction and mapping; array-like sources are read element by
// element; mapfn gets (value, index) with thisArg; every result is converted right after its call.
const show = (v: Uint8Array | Int8Array): string => `${v instanceof Int8Array ? "i8" : "u8"} ${v.length}:${[...v].join(",")}`;

console.log(show(Uint8Array.from([1, 2, 300, -1])), show(Int8Array.from([1, 2, 300, -1])));
console.log(show(Uint8Array.from([])), show(Int8Array.from([0.5, -0.5, 127.9, 128, NaN, Infinity])));
console.log(show(Uint8Array.of(1, -1, 256, 3.7)), show(Int8Array.of()), show(Int8Array.of(255, 128, -129)));
console.log(Uint8Array.from([1]) instanceof Uint8Array, Int8Array.from([1]) instanceof Int8Array, Int8Array.of(1) instanceof Uint8Array);

// mapfn arguments and thisArg
console.log(show(Uint8Array.from([10, 20, 30], (v: number, k: number) => v + k)));
const ctx = { base: 100 };
console.log(show(Int8Array.from([1, 2], (v: number, k: number): number => ctx.base + v * 10 + k)));
console.log(show(Uint8Array.from("abc", (ch: string, k: number) => ch.charCodeAt(0) + k)));
console.log(show(Uint8Array.from({ length: 4 }, (_v: unknown, k: number) => k * k)));
console.log(show(Int8Array.from({ length: 3, 1: 5 }, (v: number | undefined, k: number) => (v === undefined ? -k : v))));

// other iterables
console.log(show(Uint8Array.from(new Set([5, 6, 5, 257]))));
console.log(show(Uint8Array.from(new Map([[1, 2], [3, 4]]), (e: [number, number]) => e[0] * 10 + e[1])));
function* gen(): Generator<number> { yield 1; yield 2; yield 3; }
console.log(show(Int8Array.from(gen(), (v: number) => -v)));
console.log(show(Uint8Array.from([7, 8, 9].values())));
console.log(show(Uint8Array.from(new Int8Array([-1, -128, 5]))), show(Int8Array.from(new Uint8Array([255, 128, 5]))));

// iterator protocol: everything collected before the first mapping call; no close on mapping errors
class Counter {
  constructor(private n: number, private log: string[]) {}
  [Symbol.iterator](): Iterator<number> {
    let i = 0;
    const log = this.log;
    const n = this.n;
    log.push("open");
    return {
      next: (): IteratorResult<number> => { log.push("next " + i); return i < n ? { done: false, value: i++ } : { done: true, value: undefined }; },
      return: (): IteratorResult<number> => { log.push("return"); return { done: true, value: undefined }; },
    };
  }
}
let log: string[] = [];
const mapped = Uint8Array.from(new Counter(3, log), (v: number, k: number): number => { log.push(`map ${v} ${k}`); return v * 2; });
console.log(show(mapped), log.join("; "));
log = [];
const failure = new Error("map failure");
try {
  Int8Array.from(new Counter(3, log), (v: number): number => { if (v === 1) throw failure; return v; });
} catch (e) { console.log("map error", e === failure, log.join("; ")); }

// a source mutated by mapfn: iterable values were already collected...
const arr = [1, 2, 3];
console.log(show(Uint8Array.from(arr, (v: number, k: number): number => { arr[2] = 99; return v + k; })));
const bytes = new Uint8Array([1, 2, 3]);
console.log(show(Uint8Array.from(bytes, (v: number): number => { bytes[2] = 99; return v; })), show(bytes));
// ...while array-like elements are read live
class Live {
  length = 3;
  0 = 1;
  1 = 2;
  2 = 3;
}
const live = new Live();
console.log(show(Int8Array.from(live as unknown as ArrayLike<number>, (v: number, k: number): number => { live[2] = 50; return v + k; })));

// each mapped value is converted before the next mapping call
class Noisy {
  constructor(private n: number) {}
  valueOf(): number { console.log("valueOf", this.n); return this.n; }
}
const noisyMap = (v: number): unknown => { console.log("map", v); return new Noisy(v * 3); };
console.log(show(Uint8Array.from([1, 2], noisyMap as unknown as (v: number) => number)));
const noisyItems: unknown[] = [new Noisy(1), new Noisy(-2)];
console.log(show(Int8Array.of(...(noisyItems as number[]))));


// errors: mapfn checked first, null / undefined sources, too long, conversion failures
class Watched {
  get [Symbol.iterator](): () => Iterator<number> { console.log("iterator read"); return (): Iterator<number> => [1].values(); }
}
for (const bad of [null, 1, "f", {}]) {
  try { Uint8Array.from(new Watched() as unknown as number[], bad as unknown as (v: number) => number); } catch (e) { console.log("mapfn", (e as Error).name); }
}
try { Uint8Array.from(null as unknown as number[]); } catch (e) { console.log("null", (e as Error).name); }
try { Int8Array.from(undefined as unknown as number[]); } catch (e) { console.log("undefined", (e as Error).name); }
try { Uint8Array.from({ length: Infinity }); } catch (e) { console.log("length", (e as Error).name); }
const bad = new Error("bad value");
class Throwing { valueOf(): number { throw bad; } }
const throwingMap = (v: number): unknown => (v === 2 ? new Throwing() : v);
try { Uint8Array.from([1, 2], throwingMap as unknown as (v: number) => number); } catch (e) { console.log("convert", e === bad); }
const throwingItems: unknown[] = [1, new Throwing()];
try { Int8Array.of(...(throwingItems as number[])); } catch (e) { console.log("of convert", e === bad); }
