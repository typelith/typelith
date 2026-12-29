// Bindings of a for-of / for-in head are in TDZ while the iterated expression is evaluated, and are never initialized. Compound assignment, logical assignment and `++` / `--` read the left side first,
// and the read throws: the right side is not evaluated. Plain assignment evaluates the right side and then throws on the write.
let calls = 0;
function side(): number { calls++; return 1; }
function attempt(tag: string, f: () => void): void {
  calls = 0;
  try {
    f();
    console.log(tag, "no throw", calls);
  } catch (e) {
    console.log(tag, (e as Error).name, (e as Error).message, calls);
  }
}

const fs: [string, () => void][] = [];
for (let x of [1, 2].map((v) => {
  if (v === 1) {
    fs.push(["read", () => { void x; }]);
    fs.push(["assign", () => { x = side(); }]);
    fs.push(["add", () => { x += side(); }]);
    fs.push(["shift", () => { x <<= side(); }]);
    fs.push(["or", () => { x ||= side(); }]);
    fs.push(["and", () => { x &&= side(); }]);
    fs.push(["nullish", () => { x ??= side(); }]);
    fs.push(["postfix inc", () => { x++; }]);
    fs.push(["prefix dec", () => { --x; }]);
    fs.push(["value", () => { const r = x++ + side(); void r; }]);
    fs.push(["nested", () => { x = (x += side()); }]);
  }
  return v;
})) {
  x += 10;
  x++;
  x ||= 1;
  console.log("body", x);
}
for (const [tag, f] of fs) attempt(tag, f);

const gs: [string, () => void][] = [];
function keys(o: Record<string, number>): Record<string, number> { return o; }
for (let k in keys({ a: (gs.push(["for-in", () => { k += "z"; }]), 1) })) {
  k += "!";
  console.log("key", k);
}
for (const [tag, f] of gs) attempt(tag, f);

// an inner binding of the same name is unaffected
const hs: (() => number)[] = [];
for (let y of [3].map((v) => { hs.push(() => { let y = v; y += 1; y++; return y; }); return v; })) console.log("outer", y);
console.log("shadow", hs[0]!());
// patterns in a for head that need statements of their own
for (let [a = 0] = new Set([1]); a < 3; a++) console.log(a);
for (let [x = one(), y = one()] = [] as number[]; x < 2; x++) console.log(x, y);
function one(): number { return 1; }
// functions declared after `using` belong to the whole block
function hoisted(): void {
  early();
  using r = { [Symbol.dispose](): void {} };
  const s = "h";
  late();
  function early(): void { console.log("h"); }
  function late(): void { console.log(s); }
}
hoisted();
