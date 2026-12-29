// A local function reached through any number of conversions.
type F = () => number;
function twice(): number {
  const a = ((): number => 1) as unknown as F;
  const b = a as unknown as F;
  return b();
}
function thrice(n: number): number {
  const a = ((): number => n) as unknown as F;
  const b = a as unknown as F;
  const c = b as unknown as F;
  return a() + b() + c();
}
const once = ((): number => 3) as unknown as F;
console.log(twice(), thrice(2), once());
