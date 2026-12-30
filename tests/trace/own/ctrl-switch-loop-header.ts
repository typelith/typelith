// A dispatch on strings can be the first thing in a loop body that has no condition before it: the block it starts in is the loop
// header, and the values the loop changes are read there.
function id<T>(x: T): T { return x; }

let w = 0;
do {
  switch (id<string>("a")) { case "b": break; }
} while (++w < 3);
console.log(w);

function kinds(values: readonly unknown[]): string {
  let out = "", i = 0;
  for (;;) {
    switch (typeof values[i]) {
      case "number": out += "n"; break;
      case "string": out += "s"; break;
      case "undefined": return out;
      default: out += "?";
    }
    i++;
  }
}
console.log(kinds([1, "a", {}, 2]));

function machine(start: string): string {
  let state = start, steps = 0, path = "";
  while (true) {
    switch (state) {
      case "a": state = "b"; break;
      case "b": state = steps > 4 ? "end" : "c"; break;
      case "c": state = "d"; steps++; continue;
      case "d": state = "e"; break;
      case "e": state = "b"; break;
      case "end": return path + steps;
      default: return "unknown " + state;
    }
    path += state[0];
    steps++;
  }
}
console.log(machine("a"), machine("x"));

function nested(rows: readonly string[]): number {
  let r = 0, sum = 0;
  do {
    let k = 0;
    do {
      switch (rows[r]!) { case "x": sum += 1; break; case "y": sum += 10; break; case "z": sum += 100; }
    } while (++k < 2);
  } while (++r < rows.length);
  return sum;
}
console.log(nested(["x", "z", "y", "q"]));

function guarded(rows: readonly string[]): string {
  let i = 0, out = "";
  do {
    try {
      switch (rows[i]!) { case "throw": throw new Error("t" + i); case "ok": out += "o"; }
    } catch (e) { out += (e as Error).message; } finally { i++; }
  } while (i < rows.length);
  return out;
}
console.log(guarded(["ok", "throw", "no", "ok"]));
