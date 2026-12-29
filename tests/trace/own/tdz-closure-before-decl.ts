// Calling a closure before the declaration. Module-level and function-local let / const read by closures built before the declaration throw ReferenceError (every time in a loop),
// after the declaration runs the same closure reads the value, including repeated reads in a hot loop.
function check(name: string, f: () => unknown): void {
  try {
    console.log(name, f());
  } catch (e) {
    console.log(name, e instanceof ReferenceError, (e as Error).message);
  }
}

const readLimit = (): number => LIMIT * 2;
function sumTo(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) s += i % LIMIT;
  return s;
}
check("arrow before", readLimit);
check("loop before", () => sumTo(10));
for (let i = 0; i < 3; i++) check("iter " + i, readLimit);
const LIMIT = 7;
check("arrow after", readLimit);
check("loop after", () => sumTo(1000));

function local(): void {
  const get = (): number => v + 1;
  check("local before", get);
  let v = 10;
  check("local after", get);
  let total = 0;
  for (let i = 0; i < 100; i++) total += get();
  console.log("local total", total);
}
local();

let saved: (() => string) | null = null;
function keep(f: () => string): void { saved = f; }
keep(() => label);
check("saved before", () => saved!());
const label = "ready";
check("saved after", () => saved!());

class Counter {
  bump(): number { return STEP + 1; }
}
const early = new Counter();
check("method before", () => early.bump());
const STEP = 3;
let acc = 0;
for (let i = 0; i < 1000; i++) acc += early.bump();
console.log("method after", acc);
