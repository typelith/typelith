// Fresh arrays take the array type they land on (t5-ctxtype.ts): let initialisers, assignments,
// returns, expression bodies, call arguments and nested literals; writes of other element types then fit.
const a: unknown[] = [1, 2];
a.push("x");
function r(): (number | string)[] { return [1, 2]; }
const b = r(); b.push("y");
let c: (string | number)[] | undefined;
c = [3];
c.push("z");
function take(xs: unknown[]): number { xs.push(true); return xs.length; }
const nested: unknown[][] = [[1], [2, 3]];
nested[0]!.push("n");
const arrow = (): unknown[] => [7];
const d = arrow(); d.push("w");
console.log(a.length, a[2], b.length, b[2], c.length, c[1], take([1, 2]), nested[0]!.length, d.length, d[1]);
