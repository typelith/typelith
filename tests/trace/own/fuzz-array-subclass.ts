// `class AA extends Array<number>` is rejected at compile time with TSS1065 (consistent with Promise / RegExp subclasses; see expect-reject.txt).
class AA extends Array<number> { sum(): number { let s = 0; for (const x of this) s += x; return s; } }
const aa = new AA();
aa.push(1, 2, 3);
console.log(aa.length, aa.sum(), Array.isArray(aa), aa instanceof AA);
const m = aa.map((x) => x * 2);
console.log(m.length, m instanceof AA, m.join(","));
