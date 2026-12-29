// an unhandled rejection prints its reason: not just `Uncaught (in promise)` but, as the wasm host does, `Uncaught <Name: message>`.
// The reason rejects after an await and the message contains non-ASCII characters (the result bytes are UTF-8, written as is).
async function step(n: number): Promise<number> {
  await null;
  return n + 1;
}

async function f(): Promise<void> {
  const v = await step(1);
  console.log("step", v);
  throw new TypeError("bad value é " + v);
}

console.log("before");
f();
console.log("after");
