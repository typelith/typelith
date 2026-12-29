// The ?? operator and ??= on null/undefined (but not on 0, "" or NaN).
function orDefault(x: number | undefined | null): number {
  return x ?? -1;
}
console.log(orDefault(5), orDefault(0), orDefault(NaN), orDefault(undefined), orDefault(null));
function name(s: string | undefined): string {
  return s ?? "anon";
}
console.log(name("x"), name(""), name(undefined));
let cache: string | undefined = undefined;
let computed = 0;
function get(): string {
  cache ??= `value${++computed}`;
  return cache;
}
console.log(get(), get(), computed);
const a: number | null = null;
const b: number | undefined = undefined;
console.log(a ?? b ?? 3);
let calls = 0;
function side(): number {
  calls++;
  return 9;
}
const present: number | undefined = 1;
console.log(present ?? side(), calls);
const zero: number | undefined = side() - 9;
const emptyStr: string | undefined = String(zero).slice(1);
console.log(zero || 5, zero ?? 5, emptyStr || "e", emptyStr ?? "e", calls);
