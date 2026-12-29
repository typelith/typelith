// A value of type `(() => number) & { x: number }` keeps its structural guard when it crosses a function-typed
// position (the guard checks the `x` member, it is not folded away as a pure-callable guard).
type Tagged = (() => number) & { x: number };
function fn(): number { return 14; }
fn.x = 7;
const t: Tagged = fn;
function viaFn(f: () => number): () => number { return f; }
function viaHof(f: () => number, g: (f: () => number) => () => number): () => number { return g(f); }
function readX(f: () => number): number { return (f as Tagged).x + f(); }
console.log(readX(viaFn(t)), readX(viaHof(t, viaFn)), viaFn(t)());
