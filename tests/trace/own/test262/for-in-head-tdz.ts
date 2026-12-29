// The RHS closes over an uninitialized environment distinct from each iteration.
function check(f: () => void): void {
  try {
    f();
    console.log("no error");
  } catch (e) {
    console.log(e instanceof ReferenceError);
  }
}
let x = "outside";
const before = () => x;
let read = () => {};
let write = () => {};
let body = () => "";
for (let x in {
  a: read = () => { typeof x; },
  b: write = () => { x = (console.log("rhs"), "changed"); },
}) {
  body = () => x;
}
check(read);
check(write);
console.log(before(), body());
export {};
