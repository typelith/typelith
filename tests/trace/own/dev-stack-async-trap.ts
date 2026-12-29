// @deviation: #6 — An async function that recurses before its first await grows the stack like a plain call and traps
// ("call stack exhausted"); The recursion cycle checks the stack on entry
async function down(n: number): Promise<number> {
  if (n === 0) return 0;
  const r = await down(n - 1);
  return r + 1;
}
async function main(): Promise<void> {
  console.log("shallow", await down(20));
  console.log("before");
  try {
    // JS: RangeError (Maximum call stack size exceeded), caught below
    console.log(await down(100000000));
  } catch (e) {
    // JS: caught true
    console.log("caught", e instanceof RangeError);
  }
  // JS: after
  console.log("after");
}
main();
