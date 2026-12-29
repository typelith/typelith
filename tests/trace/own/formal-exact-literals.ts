// @deviation: #1 — Checks literal targets at casts and parameter boundaries. Node erases the casts.
function check(f: () => unknown): void {
  try { console.log("accepted", f()); }
  catch (e) { console.log(e instanceof TypeError); }
}
function onlyA(x: "a"): string { return x; }
check(() => false as unknown as true);
check(() => 2 as unknown as 1);
check(() => "b" as unknown as "a");
check(() => 3 as unknown as 1 | 2);
const through = onlyA as unknown as (x: unknown) => string;
check(() => through("b"));
const large = 18446744073709551619n;
check(() => 3n as unknown as typeof large);
console.log((large as unknown as typeof large) === large);
