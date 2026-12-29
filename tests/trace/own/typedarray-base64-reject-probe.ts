// toBase64 / toHex / setFromBase64 / setFromHex exist on Uint8Array only (ECMA-262 2026): calling one on any other
// TypedArray is a compile-time error (TS2339) here; Node has no such method either (TypeError at run time).
const u = new Uint8Array(2);
console.log(typeof u.toBase64, typeof u.toHex);
try {
  console.log(new Float64Array(4).toBase64());
} catch (e) {
  console.log("Float64Array", e instanceof TypeError);
}
