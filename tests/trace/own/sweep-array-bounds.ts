// boundary argument sweep: array methods × boundary indices. Any trap is a bug; only the class names of exceptions are compared
const B: number[] = [0, 1, 2, 3, 4, 5, -1, -2, -5, -6, 0.5, 1.9, -0.5, NaN, Infinity, -Infinity, 4294967295, 4294967296, 2147483647, 2147483648, -2147483648, -2147483649, 1e21];
function show(label: string, f: () => string): void {
  let r: string;
  try { r = f(); } catch (e) { r = "!" + (e instanceof Error ? e.name : "throw"); }
  console.log(label + " " + r);
}
function nums(): number[] { return [10, 20, 30, 40, 50]; }
function strs(): string[] { return ["a", "b", "c", "d", "e"]; }
function j(a: readonly (number | string | undefined)[]): string { let r = ""; for (let i = 0; i < a.length; i++) r += (i > 0 ? "," : "") + String(a[i]); return r; }
for (const x of B) {
  show("at " + x, (): string => String(nums().at(x)) + "|" + String(strs().at(x)));
  show("idx " + x, (): string => String(nums()[x]) + "|" + String(strs()[x]));
  show("slice1 " + x, (): string => j(nums().slice(x)) + "|" + j(strs().slice(x)));
  show("includes " + x, (): string => String(nums().includes(30, x)) + String(nums().indexOf(30, x)) + String(nums().lastIndexOf(30, x)));
  show("fill1 " + x, (): string => j(nums().fill(7, x)) + "|" + j(strs().fill("z", x)));
  show("splice1 " + x, (): string => { const a = nums(); const r = a.splice(x); return j(a) + "/" + j(r); });
  show("ssplice1 " + x, (): string => { const a = strs(); const r = a.splice(x); return j(a) + "/" + j(r); });
  show("with " + x, (): string => j(nums().with(x, 99)) + "|" + j(strs().with(x, "W")));
  show("flat " + x, (): string => String([[1, [2, [3]]]].flat(x).length));
  for (const y of B) {
    show("slice " + x + " " + y, (): string => j(nums().slice(x, y)) + "|" + j(strs().slice(x, y)));
    show("fill " + x + " " + y, (): string => j(nums().fill(7, x, y)) + "|" + j(strs().fill("z", x, y)));
    show("splice " + x + " " + y, (): string => { const a = nums(); const r = a.splice(x, y, 1, 2); return j(a) + "/" + j(r); });
    show("ssplice " + x + " " + y, (): string => { const a = strs(); const r = a.splice(x, y, "p"); return j(a) + "/" + j(r); });
    show("copyWithin " + x + " " + y, (): string => j(nums().copyWithin(x, y)) + "|" + j(strs().copyWithin(x, y)) + "|" + j(nums().copyWithin(1, x, y)));
    show("toSpliced " + x + " " + y, (): string => j(nums().toSpliced(x, y)) + "|" + j(strs().toSpliced(x, y, "q")));
  }
}
const L: number[] = [0, 1, 3, 5, 6, 8, 100];
for (const n of L) {
  show("len= " + n, (): string => { const a = strs(); a.length = n; return String(a.length) + ":" + j(a.slice(0, 8)); });
  show("new Array " + n, (): string => { const a = new Array<string>(n); return String(a.length); });
  show("push after len " + n, (): string => { const a = strs(); a.length = n; a.push("x"); return String(a.length) + ":" + String(a[a.length - 1]); });
}
for (const x of [-1, 0.5, NaN, Infinity, 4294967296, -0.5]) {
  show("badlen " + x, (): string => { const a = strs(); a.length = x; return String(a.length); });
  show("bad new Array " + x, (): string => String(new Array<string>(x).length));
}
