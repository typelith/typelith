// string | number values printed and compared.
const vals: (string | number)[] = ["1", 1, "", 0, "-0", -0, "NaN", NaN, 1.5, "1.5"];
for (const v of vals) console.log(v, typeof v === "string" ? `"${v}"` : `${v}`);
function eq(a: string | number, b: string | number): boolean {
  return a === b;
}
console.log(eq("1", 1), eq(1, 1), eq("a", "a"), eq(0, -0), eq(NaN, NaN));
function key(x: string | number): string {
  return typeof x === "number" ? `n${x}` : `s${x}`;
}
console.log(vals.map(key).join(","));
let u: string | number = 5;
console.log(u);
u = "five";
console.log(u, u.length);
