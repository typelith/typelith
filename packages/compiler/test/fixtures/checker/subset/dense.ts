// Dense arrays, no `export let`, static function properties (syntax.ts, calls.ts).
// @expect TSS1044
const holes = [1, , 3];
const xs = [1, 2, 3];
// @expect TSS1005
delete xs[0];
xs.length = 1; // shortening is allowed
const [, second] = [4, 5]; // an elision in a destructuring pattern is not a hole
// @expect TSS1043
export let counter = 0;
export const fixed = 1;
function tag(): string { return "t"; }
tag.label = "static"; // a top-level static property
export function attach(): void {
  tag.label = "dynamic"; // the slot is declared statically above: a plain write
}
if (xs.length > 0) {
  // @expect TSS1066
  tag.extra = 1; // declared only here: not a static site
}
function makeCounter(start: number): (d: number) => number {
  function inner(d: number): number {
    inner.k = inner.k + d; // written from inside the function itself
    return inner.k;
  }
  inner.k = start; // a static site in the same statement list
  const reset = (): void => {
    inner.k = 0; // a sibling closure
  };
  reset();
  return inner;
}
console.log(holes.length, xs.length, second, counter, fixed, tag.label, makeCounter(1)(2));
