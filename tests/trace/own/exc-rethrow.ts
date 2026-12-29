// Rethrowing and wrapping errors.
class Wrapped extends Error {
  constructor(message: string, public inner: Error) {
    super(message);
  }
}
function level3(): void {
  throw new Error("disk full");
}
function level2(): void {
  try {
    level3();
  } catch (e) {
    console.log("level2 saw", e instanceof Error ? e.message : "?");
    throw e;
  }
}
function level1(): void {
  try {
    level2();
  } catch (e) {
    if (e instanceof Error) throw new Wrapped("save failed", e);
    throw e;
  }
}
try {
  level1();
} catch (e) {
  if (e instanceof Wrapped) console.log(e.message, "<-", e.inner.message);
}
function tryParse(s: string): number {
  const n = Number(s);
  if (Number.isNaN(n)) throw new SyntaxError(`bad number: ${s}`);
  return n;
}
let sum = 0;
for (const s of ["1", "x", "2", "3y", "4"]) {
  try {
    sum += tryParse(s);
  } catch (e) {
    if (e instanceof SyntaxError) console.log(e.message);
    else throw e;
  }
}
console.log(sum);
