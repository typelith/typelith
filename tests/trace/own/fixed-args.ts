// rule inline-fixed-args (mir/trial.ts, mir/sroa.ts): when the callee reads the argument array only at fixed positions, splice it in and remove the array.
let log = "";
function tick(s: string, v: number): number {
  log += s;
  return v;
}
function first(...xs: number[]): number {
  return xs.length === 0 ? -1 : xs[0]!;
}
function pair(a: number, ...xs: number[]): number {
  return xs.length >= 2 ? a + xs[0]! * 10 + xs[1]! * 100 : xs.length;
}
function grow(...xs: number[]): number {
  xs.push(7);
  return xs.length;
}
function keep(...xs: number[]): number[] {
  return xs;
}
function cmp(a: number, b: number): number {
  return String(a as unknown) < String(b as unknown) ? -1 : 1;
}
let s = 0;
for (let i = 0; i < 50; i++) s += cmp(i, 50 - i) + first(i) + pair(i, 1, 2) + Number("4") + first();
console.log(s);
console.log(String(), String(undefined), String(null), String(12.5), String("a"), String(true));
console.log(Number(), Number("0x10"), Number(null), Number(" 3 "), Number("x"));
console.log(first(), first(1), first(tick("a", 2), tick("b", 3)), log);
console.log(pair(1), pair(1, 2), pair(1, 2, 3), pair(1, 2, 3, 4));
console.log(grow(), grow(1, 2), keep(1, 2).length, keep()[0]);
const o: unknown = { toString(): string { return "obj"; } };
console.log(String(o), String([1, 2]), String(String(1) + String(2)));
