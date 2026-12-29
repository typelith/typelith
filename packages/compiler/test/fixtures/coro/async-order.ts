// ordering of async / await (microtask ticks as in Node)
async function b(x: number): Promise<number> {
  console.log("b", x);
  await null;
  console.log("b resumed", x);
  return x + 10;
}

async function a(n: number): Promise<number> {
  console.log("a start", n);
  const x = await n;
  console.log("a after await", x);
  const y = await b(x);
  console.log("a got", y);
  return y * 2;
}

async function chain(): Promise<string> {
  const p = a(7);
  console.log("chain holds a promise");
  const v = await p;
  return "chain " + v;
}

a(1).then((v) => console.log("then a1", v));
a(5).then((v) => console.log("then a5", v));
chain().then((s) => console.log(s));
console.log("sync end");
