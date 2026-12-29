// A read before initialization is not rejected; it keeps a runtime TDZ check.
function readX(): number {
  return x;
}
try {
  console.log(readX());
} catch (e) {
  console.log("x", e instanceof ReferenceError);
}
let x = 1;
console.log(readX());
