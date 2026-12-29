// Edges of literal classes ($obj): literals in dead branches (t3 removes the construction site, members never run), construction sites in switch clauses
function make(flag: boolean): number {
  let local = 5;
  if (false) {
    return { get x(): number { return local; } }.x;
  }
  local++;
  return flag ? local : 0;
}
function sw(k: number): number {
  switch (k) {
    case 0:
      let x = 42;
    case 1: {
      const o = { get v(): number { return x; } };
      x = 7;
      return o.v;
    }
  }
  return -1;
}
function sw2(k: number): number {
  switch (k) {
    case 0:
      let y = 42;
    case 1:
      return { get v(): number { return y; } }.v;
  }
  return -1;
}
console.log(make(true), make(false), sw(0), sw2(0));

// The method uses this, so the dictionary becomes a literal class. Its key still runs once before the value.
function key(): "x" { console.log("key"); return "x"; }
function value(): number { console.log("value"); return 7; }
const d: Record<string, unknown> = { [key()]: value(), me() { return this; } };
console.log(d["x"]);
