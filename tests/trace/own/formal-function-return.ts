// @deviation: #1 — Checks dynamic function returns. Node erases the cast.
const checked = (() => "s") as unknown as () => number;
try {
  checked();
  console.log("accepted");
} catch (error) {
  console.log(error instanceof TypeError);
}

const outer = (() => () => "s") as unknown as () => () => number;
try {
  const inner = outer();
  console.log("returned function");
  inner();
  console.log("accepted");
} catch (error) {
  console.log(error instanceof TypeError);
}

const original = () => "bad";
const cast = original as unknown as () => number;
console.log(original === (cast as unknown));
try {
  ((() => "bad") as unknown as (() => number) | undefined)!();
  console.log("accepted optional");
} catch (error) {
  console.log(error instanceof TypeError);
}
const callbacks = [original] as unknown as (() => number)[];
try {
  callbacks[0]!();
  console.log("accepted element");
} catch (error) {
  console.log(error instanceof TypeError);
}

function invoke(f: () => number): void { f(); }
try {
  invoke((() => {}) as unknown as () => number);
  console.log("accepted void");
} catch (error) {
  console.log(error instanceof TypeError);
}
try {
  const literal = (() => 2) as unknown as () => 1;
  literal();
  console.log("accepted literal");
} catch (error) {
  console.log(error instanceof TypeError);
}
