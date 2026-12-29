// Spreading {} / null / undefined objects; object rest in assignments; destructuring null throws.
function nullObject(): {} | null { return null; }
function undef(): {} | undefined { return undefined; }
console.log({ ...nullObject() }, { a: 1, ...undef() }, Object.keys({ ...nullObject() }).length);
let rest: {} = {};
try {
  ({ ...rest } = null as unknown as {});
} catch (e) { console.log("rest of null:", e instanceof TypeError); }
const src = { a: 1, b: 2, c: 3 };
let a = 0;
let others: {} = {};
({ a, ...others } = src);
console.log(a, others);
try {
  const arr: ({ x: number } | undefined)[] = [undefined];
  const { x } = arr[0]!;
  console.log(x);
} catch (e) { console.log("destructure undefined:", e instanceof TypeError); }
function f({ p }: { p: number } = { p: 4 }): number { return p; }
console.log(f());
