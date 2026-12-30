// `typeof`, `===` and `??` ask a value for no type. The checker's narrowing can be wrong about it without any cast: an `object` can be a
// function, and a generic value loses undefined together with null. Such an operand must not be checked against the narrowed type.
function kind(x: object | string): string {
  if (typeof x === "object") return "object";
  return "rest " + typeof x;
}
console.log(kind(() => 0), kind("s"), kind({}));

function same(x: object | string, y: string): boolean {
  if (typeof x === "object") return false;
  return x === y || y === x;
}
console.log(same(() => 0, "a"), same("a", "a"), same({}, "a"));

function choose(x: object | string): string {
  if (typeof x === "object") return "object";
  switch (typeof x) {
    case "string": return "string";
    default: return "other";
  }
}
console.log(choose(() => 0), choose("s"));

function generic<T extends string | null | undefined>(x: T): string {
  if (x === null) return "null";
  return typeof x;
}
console.log(generic(undefined), generic(null), generic("s"));

function second<T extends string | null | undefined>(x: T): string {
  if (x === undefined) return "undefined";
  return typeof x + (x === null);
}
console.log(second(undefined), second(null), second("s"));

// Written in a try block and read after it, captured by a closure, assigned in a loop
function shared(x: object | string): string {
  let y = x, out = "";
  try { y = x; out += "try "; } catch { y = "caught"; }
  if (typeof y === "object") return out + "object";
  return out + typeof y;
}
console.log(shared(() => 0), shared("s"));

function captured(x: object | string): string {
  let y = x;
  const set = (v: object | string): void => { y = v; };
  set(x);
  if (typeof y === "object") return "object";
  return typeof y;
}
console.log(captured(() => 0), captured("s"));

function loop(xs: readonly (object | string)[]): string {
  let out = "";
  for (let x of xs) {
    if (typeof x === "object") { out += "o"; continue; }
    out += (typeof x)[0];
  }
  return out;
}
console.log(loop([() => 0, "s", {}]));

// A use that does ask for a type is still checked
function length(x: object | string): number {
  if (typeof x === "object") return -1;
  return x.length;
}
console.log(length("abc"), length({}));
