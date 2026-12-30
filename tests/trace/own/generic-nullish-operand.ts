// @deviation: #1 — arithmetic with a value that is typed as a number and is undefined throws a TypeError; JavaScript gives NaN
function next<T extends number | null | undefined>(x: T): number {
  if (x === null) return 0;
  const y = x;
  return y + 1; // the checker takes y for a number, though only null is ruled out
}
console.log(next(null), next(1));
try {
  console.log(next(undefined));
} catch (e) {
  console.log(e instanceof TypeError);
}
