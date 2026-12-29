// Soundness probe r02. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const m = new Map<string, number>();
const v: number = m.get("zz")!;
console.log(v);
const ys = new Array<number>(2);
const y0: number = ys[0]!;
console.log(y0);
const u: unknown[] = ["x", "y"];
const ns = u as number[];
console.log(ns.map((n: number) => typeof n + ":" + n).join(","));
const rf = ((_m: string) => 5) as unknown as (m: string) => string;
try { console.log("aXb".replace("X", rf)); } catch (e) { console.log("threw " + String(e)); }
try { console.log("a".concat(1 as unknown as string)); } catch (e) { console.log("threw " + String(e)); }
try { console.log(parseInt(12.7 as unknown as string)); } catch (e) { console.log("threw " + String(e)); }
console.log(new Error(null as unknown as string).message);
console.log("abc".charAt("1" as unknown as number));
const sl = { size: 9, has: ((_x: number) => 1) as unknown as (x: number) => boolean, keys: () => new Set<number>([]).keys() };
console.log(new Set<number>([1, 2]).intersection(sl).size);
const p = new Promise<number>((res) => res("str" as unknown as number));
p.then((n: number) => console.log(typeof n, n));
const it: Iterable<number> = ["q"] as unknown as number[];
for (const k of new Set<number>(it)) console.log(typeof k, k + 1);
