// A parameter with a default value that a closure captures: the closure reads it at its declared type (no `undefined`),
// so indexing it inside the closure is an array access.
function pick(ps: readonly number[], checked: readonly boolean[] = [], scale = 2): number[] {
  return ps.map((p, k) => (checked[k] === true ? p * scale : p));
}
console.log(pick([1, 2, 3]).join(","), pick([1, 2, 3], [true, false, true]).join(","), pick([1, 2], [true, true], 10).join(","));
