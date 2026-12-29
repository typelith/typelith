// an `s += x` loop in a coroutine body: the MIR of the resume function is built at Session construction, so str-builder must not change its HIR (core:coroutines)
function* gen(n: number): Generator<string> {
  let s = "";
  for (let i = 0; i < n; i++) s += String(i);
  yield s;
  for (let i = 0; i < n; i++) s = s + "x" + String(i);
  yield s;
}

async function build(n: number): Promise<string> {
  let s = "a";
  for (let i = 0; i < n; i++) s += "b";
  await null;
  for (let i = 0; i < n; i++) {
    s += "c";
    if (s.length > 100) break;
  }
  return s;
}

async function main(): Promise<void> {
  for (const v of gen(4)) console.log(v);
  console.log(await build(3));
}
main();
