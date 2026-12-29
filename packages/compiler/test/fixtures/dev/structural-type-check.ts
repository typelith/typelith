// Run-time type guards of structural types and interfaces (soundness.md R1 / R1′): an interface expands to its body (the checker's
// DECL_IFACE): a callable interface needs a function, an ordinary interface and `{ x: number }` need a heap object (not number / boolean / BigInt / 64-bit box; strings, arrays and functions pass as TS
// structural assignability allows, reading a missing member gives undefined, as in Node);
// `| null`, `| undefined` and optional parameters only additionally accept those two values without skipping the check. A value arriving through a type lie throws TypeError at the first mismatch while Node keeps going with JS
// semantics, so the expected output is in structural-type-check.dev.expected.
function probe(name: string, f: () => string): void {
  try {
    console.log(name, f());
  } catch (e) {
    console.log(name, "threw", "" + e);
  }
}
interface Fn { (x: number): number }
interface Point { x: number; y: number }
type Box = { v: number };
class Pt implements Point { x = 1; y = 2; }

function callFn(f: Fn): string { return "fn " + f(2); }
function px(p: Point): string { return "point " + p.x; }
function bv(b: Box | null): string { return b === null ? "null box" : "box " + b.v; }
function ov(b?: Box | null): string { return b === undefined ? "no box" : b === null ? "null box" : "box " + b.v; }

// type lie: unknown cast with `as` to a structural type (convert.check checks by the target type)
const num: unknown = 123;
const yes: unknown = true;
const str: unknown = "xy";
const fun: unknown = () => 0;

probe("fn-ok", () => callFn((x: number) => x * 10));
probe("fn-number", () => callFn(num as Fn));
probe("point-ok", () => px({ x: 3, y: 4 }));
probe("point-class", () => px(new Pt()));
probe("point-number", () => px(num as Point));
probe("point-string", () => px(str as Point));
probe("point-fn", () => px(fun as Point));
probe("box-ok", () => bv({ v: 7 }));
probe("box-null", () => bv(null));
probe("box-number", () => bv(num as Box | null));
probe("box-true", () => bv(yes as Box | null));
probe("opt-missing", () => ov());
probe("opt-null", () => ov(null));
probe("opt-number", () => ov(num as Box | null | undefined));
probe("opt-fn", () => ov(fun as Box | null | undefined));
