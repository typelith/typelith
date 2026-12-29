function describe(v: string | null | undefined): string {
  if (v == null) return "none";
  return v != null ? v : "unreachable";
}
const xs: (number | null)[] = [1, null, 3];
let n = 0;
for (const x of xs) if (null != x) n += x;
console.log(describe(null), describe(undefined), describe("s"), n);
