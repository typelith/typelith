// @deviation: #35 — Calling .next() without an argument on Generator<number, number, number> when the yield result is consumed throws TypeError at resume
function* typed(): Generator<number, number, number> {
  const value = yield 1;
  return value + 1;
}
const cursor = typed();
console.log("first", cursor.next().value);
try {
  const done = cursor.next();
  console.log("return", done.done, String(done.value));
} catch (e) {
  console.log("caught", e instanceof TypeError);
}

function* optionalNext(): Generator<number, number, number | undefined> {
  const value = yield 1;
  return (value ?? 10) + 1;
}
const opt = optionalNext();
console.log("opt1", opt.next().value);
const optDone = opt.next();
console.log("opt2", optDone.done, optDone.value);
