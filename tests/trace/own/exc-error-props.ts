// Error name/message defaults and mutation.
const e1 = new Error();
const e2 = new Error("msg");
const e3 = new TypeError("t");
const e4 = new RangeError("r");
const e5 = new SyntaxError("s");
console.log(`[${e1.message}]`, e1.name, e2.message, e2.name);
console.log(e3.name, e4.name, e5.name, e3.message + e4.message + e5.message);
e2.message = "changed";
e2.name = "Custom";
console.log(e2.message, e2.name);
class Silent extends Error {}
const s = new Silent("quiet");
console.log(s.name, s.message, s instanceof Silent);
function describe(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : "not an error";
}
console.log(describe(e3), describe(42));
