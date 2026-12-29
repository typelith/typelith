// @deviation: #27 — import() with a string literal is resolved at compile time: the module is initialized at program start with the static imports (before the importing module; JS evaluates it when import() runs), and the namespace is a plain object of the exports' values at the time of the call (exports are never reassigned: an exported `let` is TSS1043)
async function run(): Promise<void> {
  const m = await import("./module.js");
  console.log(m.answer, m.bump(2), m.bump(3), m.getCounter());
  const p = new m.Pt(1, 2);
  console.log(p.sum(), p instanceof m.Pt, m.default("x"));
  const again = await import("./module.js");
  console.log(again.answer, again.getCounter());
  import("./module.js").then((x) => console.log("then", x.answer));
}
console.log("main start");
run().then(() => console.log("done"));
