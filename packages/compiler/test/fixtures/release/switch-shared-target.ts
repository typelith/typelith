// Reading a small array that never leaves its function is a chain of `===` on the index, and that chain becomes a switch whose
// arms all go to the block that takes the element: many edges from one block into another, each with its own value.
function inBounds(i: number): string {
  const labels = ["", "left", "右", "longer"];
  return labels[i & 3]! + "|" + labels[(i + 1) & 3]!;
}
// The default goes there too.
function anywhere(i: number): string {
  const labels = ["", "left", "右", "longer"];
  const sizes = [10, 0.5, -0, 40];
  return `${labels[i] ?? "none"}:${labels[i]}:${sizes[i]}:${Object.is(sizes[i], -0)}`;
}
// Equal elements share an edge.
function repeated(i: number): string {
  const twice = ["a", "b", "a", "b"];
  const same = ["s", "s", "s", "s"];
  const mixed = [1, "one", true, null, "one"];
  return `${twice[i & 3]!}:${twice[i] ?? "a"}:${same[i & 3]!}:${same[i]}:${String(mixed[i])}`;
}
for (const f of [inBounds, anywhere, repeated]) console.log([0, 1, 2, 3, 4, -1, 1.5, NaN].map(f).join(" "));

// At the top level of a module, in a loop.
const labels = ["", "left", "右", "longer"];
let s = "";
for (let i = 0; i < 9; i++) s += labels[i & 3]! + ":" + labels[(i + 1) & 3]! + ";";
console.log(s);

const ofNumber = (n: number): number => n === 7 ? 70 : n === 8 ? 80 : n === 9 ? 70 : n === -1 ? 0 : 1;
console.log([7, 8, 9, -1, 0, 7.5].map(ofNumber).join(" "));
const ofString = (k: string): number => k === "red" ? 1 : k === "green" ? 2 : k === "blue" ? 3 : k === "grey" ? 1 : k === "" ? 5 : 0;
console.log(["red", "green", "blue", "grey", "", "pink"].map(ofString).join(" "));

function guarded(i: number): string {
  const names = ["", "left", "右", "longer"];
  const twice = ["a", "b", "a", "b"];
  let last = "start";
  try {
    last = names[i & 3]!;
    if (i > 5) throw new Error(names[(i + 1) & 3]);
    last += twice[(i + 1) & 3]!;
  } catch (e) {
    last += "!" + (e as Error).message + names[i & 1]!;
  }
  return last;
}
console.log([0, 1, 2, 3, 6, 7].map(guarded).join(" "));

function* steps(n: number): Generator<string, number, number> {
  let at = n;
  for (let i = 0; i < 6; i++) {
    const names = ["", "left", "右", "longer"];
    at += yield names[at & 3]! + ["a", "b", "a", "b"][i & 3]!;
  }
  return at;
}
const it = steps(1);
let step = it.next(0);
for (let i = 1; !step.done; i++) {
  console.log(step.value);
  step = it.next(i);
}
console.log(step.value);
async function later(i: number): Promise<string> {
  const got = await Promise.resolve(i);
  const names = ["", "left", "右", "longer"];
  return names[got & 3]! + (await names[(got + 1) & 3]!);
}
console.log((await Promise.all([0, 1, 2, 3].map(later))).join(" "));
