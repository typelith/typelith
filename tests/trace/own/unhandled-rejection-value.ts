// @deviation: #48 — The uncaught report line is formatted unlike Node.
// the rejection reason is not an Error: Node says `rejected with the reason "v"`, we and the wasm host print `Uncaught (in promise) v`.
async function g(): Promise<number> {
  await null;
  throw "plain reason";
}

g().then((v) => console.log("never", v));
console.log("sync done");
