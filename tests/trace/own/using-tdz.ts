// `using` bindings are lexical like const: a closure that reads one before the declaration ran throws
// ReferenceError, at block, function and module level; plain `using` (NodeFlags.Using) and `await using` alike.
function check(name: string, f: () => void): void {
  try {
    f();
    console.log(name, "no error");
  } catch (e) {
    console.log(name, e instanceof ReferenceError, (e as Error).message);
  }
}

function res(name: string): Disposable {
  return { [Symbol.dispose]() { console.log("dispose", name); } };
}

// module level
function getM(): boolean { return m === null; }
check("module get", () => { getM(); });
using m: Disposable | null = null;
check("module get after", () => { console.log(getM()); });

// block level
{
  function getB(): Disposable { return b; }
  check("block get", () => { getB(); });
  using b = res("b");
  check("block get after", () => { console.log(getB() === b); });
}

// function level
function fn(): void {
  const early = (): boolean => f === null;
  check("function get", () => { early(); });
  using f: Disposable | null = null;
  check("function get after", () => { console.log(early()); });
}
fn();

// a loop body: each iteration has a fresh binding in its dead zone
for (let i = 0; i < 2; i++) {
  const read = (): string => String(l !== null);
  check("loop get " + i, () => { read(); });
  using l = res("l" + i);
  console.log(read());
}

// await using, for comparison
async function af(): Promise<void> {
  const early = (): boolean => a === null;
  check("await using get", () => { early(); });
  await using a: AsyncDisposable | null = null;
  check("await using get after", () => { console.log(early()); });
}
af().then(() => console.log("done"));
