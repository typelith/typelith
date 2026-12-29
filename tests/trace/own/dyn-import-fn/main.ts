// Functions obtained from `await import()` are called through a local / destructured binding too, not only as `m.f(...)`.
async function run(): Promise<void> {
  const m = await import("./m.js");
  const f = m.add;
  console.log(f(1, 2), m.add(3, 4), m.label);
  const { add, default: d } = await import("./m.js");
  console.log(add(5, 6), d("x"));
  const fns = [m.add, add];
  console.log(fns.map((g) => g(1, 1)));
}
async function ident(): Promise<void> {
  const a = await import("./m.js");
  const b = await import("./m.js");
  console.log(a === b);
}
ident().then(() => console.log("ident"));
run().then(() => console.log("done"));
