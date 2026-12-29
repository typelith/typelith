// A loop that appends nothing leaves its start value alone, whatever it is.
function build(a: [string], n: number): unknown {
  const alias: unknown[] = a;
  alias[0] = 123;
  let s = a[0];
  for (let i = 0; i < n; i++) s += "!";
  return s;
}
function plain(start: string, n: number): string {
  let s = start;
  for (let i = 0; i < n; i++) s += "!";
  return s;
}
try { console.log(build(["x"], 0)); } catch (e) { console.log("threw", (e as Error).message); }
console.log(plain("a", 0), plain("a", 3));
