// async functions return promises; await suspends; sync code after the call runs first.
async function double(x: number): Promise<number> {
  return x * 2;
}
async function chain(start: number): Promise<string> {
  const a = await double(start);
  console.log("a", a);
  const b = await double(a);
  console.log("b", b);
  return `result ${a + b}`;
}
async function noReturn(): Promise<void> {
  console.log("inside noReturn before await");
  await null;
  console.log("inside noReturn after await");
}
async function main(): Promise<void> {
  console.log("main start");
  const p = chain(3);
  console.log("chain called");
  console.log(await p);
  const q = noReturn();
  console.log("noReturn called");
  console.log(await q);
  console.log("main end");
}
main();
