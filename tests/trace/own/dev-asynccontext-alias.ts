// @deviation: R6 — AsyncContext is a global here; Node 26 has none, so this test compares against .expected.
// The AsyncContext namespace as a value (a const alias), like Intl / Temporal; its classes resolve through the alias.
const A = AsyncContext;
console.log(typeof A, A === AsyncContext, String(A));
const v = new A.Variable<string>({ name: "k", defaultValue: "d" });
console.log(v.run("x", () => v.get()), v.get(), v instanceof AsyncContext.Variable, v instanceof A.Variable);
const snap = new A.Snapshot();
console.log(v.run("y", () => snap.run(() => v.get())));
