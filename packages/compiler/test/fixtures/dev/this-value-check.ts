// `function f(this: Counter | null)`: this is represented as Value (nullable union); the closure adapter entry still checks this_val against the declared this type
// (soundness.md R1 / R1′): a bare call through a type lie (this_val = undefined) or passing 123 throws TypeError;
// passing Counter works (`.call(null)` is currently rejected by the subset check as "no receiver passed" (TSS1019); a null probe is to be added once that is fixed). Node keeps going with JS semantics at the lie, so the expected output is in this-value-check.dev.expected.
function probe(name: string, f: () => void): void {
  try {
    f();
    console.log(name, "ok");
  } catch (e) {
    console.log(name, "threw", "" + e);
  }
}
class Counter {
  n = 7;
}
function describe(this: Counter | null): string {
  return this === null ? "null" : "counter " + this.n;
}
const viaClosure: (this: Counter | null) => string = describe;
probe("counter", () => {
  console.log(viaClosure.call(new Counter()));
});
probe("bare-lie", () => {
  const g = viaClosure as unknown as () => string;
  console.log(g());
});
probe("number-lie", () => {
  const h = viaClosure as unknown as (this: number) => string;
  console.log(h.call(123));
});
