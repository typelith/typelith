function walkStr(depsOf: (m: string) => Iterable<string>): string[] {
  const out: string[] = [];
  const it = depsOf("a")[Symbol.iterator]();
  for (let r = it.next(); !r.done; r = it.next()) out.push(r.value);
  return out;
}

function walkNum(depsOf: (m: string) => Iterable<number>): number[] {
  const out: number[] = [];
  const it = depsOf("a")[Symbol.iterator]();
  for (let r = it.next(); !r.done; r = it.next()) out.push(r.value);
  return out;
}

console.log("str-arr:", walkStr(() => ["b", "c"]).join(","));
console.log("num-arr:", walkNum(() => [1, 2, 3]).join(","));
console.log("string:", walkStr(() => "xy").join(","));
console.log("set:", walkStr(() => new Set(["s1", "s2"])).join(","));
console.log("gen:", walkStr(function* () { yield "g1"; yield "g2"; }).join(","));

// Both values() and [Symbol.iterator]() reference Array$values in the same program
const vs: string[] = [];
const vit = (["v1", "v2"] as { values(): IterableIterator<string> }).values();
for (let r = vit.next(); !r.done; r = vit.next()) vs.push(r.value);
console.log("values:", vs.join(","));
