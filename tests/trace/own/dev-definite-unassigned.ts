// @deviation: #29 — Reading a module-level `let x!: T` before its first assignment throws ReferenceError (JS reads undefined)
class Box {
  v = 7;
}
let box!: Box;
let handle!: number;

function readBox(): number {
  return box.v;
}

try {
  console.log(readBox());
} catch (e) {
  console.log(String(e));
}
try {
  console.log(handle + 1);
} catch (e) {
  console.log(String(e));
}
box = new Box();
handle = 41;
console.log(readBox(), box.v, handle + 1);
