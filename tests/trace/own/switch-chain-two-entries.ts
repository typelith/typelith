// Tests of one string in a row become one dispatch in a release build. A test in the middle can also be reached from outside of the
// row, and share its string with the branch it guards.
function flagged(flag: boolean, s: string): string {
  if (flag) { if (s === "a") return "A"; }
  if (s === "b") return "B";
  return "b";
}
for (const s of ["a", "b", "c"]) console.log(flagged(true, s), flagged(false, s));

function longer(n: number, s: string): string {
  if (n > 0) {
    if (s === "one") return "one!";
    if (s === "two") return "two" + n;
  }
  if (s === "three") return "three";
  if (n > 5) return "many three";
  if (s === "four") return ["four", s].join();
  if (s === "five") return "five";
  return "three four five";
}
for (const s of ["one", "two", "three", "four", "five", "six"]) console.log(longer(0, s), longer(1, s), longer(6, s));

function shared(flag: boolean, s: string, o: Record<string, number>): number {
  if (flag) { if (s === "x") return o["x"] ?? -1; if (s === "y") return o["y"] ?? -2; }
  if (s === "z") return o["z"] ?? -3;
  o["z"] = 9;
  return o["z"]!;
}
for (const s of ["x", "y", "z", "w"]) console.log(shared(true, s, { x: 1, z: 3 }), shared(false, s, { x: 1, y: 2 }));
