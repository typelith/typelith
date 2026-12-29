// Type-level and flow rules (types.ts, flow.ts).
// @expect TSS1001
let loose: any = 1;
// named members next to an index signature: accepted (TSS1009 lifted)
interface Mixed { a: number; [k: string]: number }
class Point { constructor(readonly x: number) {} }
// @expect TSS1024
const p: Point = { x: 1 };
const nums: number[] = [1];
const wider: (number | string)[] = nums;
const shape: { v: number } = { v: 1 };
// a shape object as a dictionary: accepted (TSS1045 lifted, one object representation)
const dict: Record<string, number> = shape;
class Later {
  // @expect TSS1034
  x!: number;
  y?: number;
}
// Dynamic patterns are compiled by std at run time.
function dynamic(s: string): RegExp { return new RegExp(s); }
// @expect TSS1037
const bad = new RegExp("[b-a]");
const good = new RegExp("/a/");
console.log(loose, p, wider, dict, new Later(), dynamic, bad, good, {} as Mixed);
function acceptDefault<A, B extends Point = { x: number }>() {}
// @expect TSS1024
acceptDefault<string>();
class Bound<T> { test<U extends T>(x: U) { return x; } }
class Inherited extends Bound<Point> {}
// @expect TSS1024
new Inherited().test({ x: 1 });
