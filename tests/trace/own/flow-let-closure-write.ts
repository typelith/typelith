// @deviation: #1 — a `let` without an annotation holds what a closure writes; using it as the type that narrowing promises is checked.
// An unannotated `let` gets its storage type from every write (undefined | number |
// string here) while each read keeps the checker's flow type. A closure's write is invisible to the flow type: `y` is typed
// number but holds "s". Reading it is fine (the read goes by the storage type); using the value as the number its
// flow type promises is checked and throws a TypeError where Node goes on with the string (Node: "narrow string s s1").
function use(f: () => void): void { f(); }
let x;
x = 0;
use(() => { x = "s"; });
const y = x;
console.log(typeof y, y);
try {
  const n: number = y;
  console.log("narrow", typeof n, n, n + 1);
} catch (e) {
  console.log("TypeError", e instanceof TypeError);
}
