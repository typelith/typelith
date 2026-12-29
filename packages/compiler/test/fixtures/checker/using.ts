// `using` / `await using` declarations and `for-of` over existing bindings.
class Res {
  constructor(readonly name: string) {}
  [Symbol.dispose](): void {
    console.log("dispose", this.name);
  }
}
class ARes {
  async [Symbol.asyncDispose](): Promise<void> {
    console.log("async dispose");
  }
}
function scope(): void {
  using a = new Res("a");
  using b = new Res("b");
  console.log("body", a.name, b.name);
}
async function ascope(): Promise<void> {
  await using r = new ARes();
  console.log("abody", r instanceof ARes);
}
scope();
void ascope();

let last = 0;
for (last of [1, 2, 3]) {
  console.log(last);
}
let p = 0;
let q = "";
for ([p, q] of [[1, "x"] as [number, string]]) {
  console.log(p, q);
}
const box = { v: 0 };
for (box.v of [5, 6]) {}
console.log(last, box.v);
