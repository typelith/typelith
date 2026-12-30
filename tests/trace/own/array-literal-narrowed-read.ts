// A release build keeps the elements of a short array literal in registers. A read whose type was narrowed must still behave like a
// read of the array: a type guard that lies gives what Node gives or a TypeError, never the bits of one type read as another.
class P { n = 41; m(): number { return this.n + 1; } }
class Q { s = "abc"; t = 7; }
class R extends P { extra = 5; }

function claims<T>(x: unknown, answer: boolean): x is T { return answer; }

function probe(name: string, node: unknown, f: () => unknown): void {
  let right: boolean;
  try { right = Object.is(f(), node); } catch (e) { right = e instanceof TypeError; }
  console.log(name, right);
}

function lies(yes: boolean): void {
  probe("field of another class", undefined, () => { const a: unknown[] = [new Q()]; return claims<P>(a[0], yes) ? a[0].n : 0; });
  probe("field of a subclass", undefined, () => { const a: P[] = [new P()]; return claims<R>(a[0], yes) ? a[0].extra : 0; });
  probe("method of another class", 1, () => { const a: unknown[] = [new Q()]; return claims<P>(a[0], yes) ? a[0].m() : 0; });
  probe("string as number", 6, () => { const a: unknown[] = ["3"]; return claims<number>(a[0], yes) ? a[0] * 2 : 0; });
  probe("number as string", undefined, () => { const a: unknown[] = [3]; return claims<string>(a[0], yes) ? a[0].length : 0; });
  probe("boolean as number", 2, () => { const a: unknown[] = [yes]; return claims<number>(a[0], yes) ? a[0] * 2 : 0; });
  probe("number as class", undefined, () => { const a: unknown[] = [3]; return claims<P>(a[0], yes) ? a[0].n : 0; });
  probe("undefined as number", NaN, () => { const a: unknown[] = [undefined]; return claims<number>(a[0], yes) ? a[0] * 2 : 0; });
  probe("string as array", 3, () => { const a: unknown[] = ["abc"]; return claims<number[]>(a[0], yes) ? a[0].length : 0; });
  probe("second element", undefined, () => { const a: unknown[] = [new P(), new Q()]; return claims<P>(a[1], yes) ? a[1].n : 0; });
}
lies(true);

function field(k: number, yes: boolean): unknown {
  const a: unknown[] = [new P(), new Q(), "z", 4];
  return claims<P>(a[k], yes) ? a[k].n : 0;
}
function double(k: number, yes: boolean): unknown {
  const a: unknown[] = [3, "3", "z", true];
  return claims<number>(a[k], yes) ? a[k] * 2 : 0;
}
for (let k = 0; k < 4; k++) {
  probe(`field, index ${k}`, k === 0 ? 41 : undefined, () => field(k, true));
  probe(`number, index ${k}`, [6, 6, NaN, 2][k], () => double(k, true));
}

// Branches that are never taken, and those that are
function kinds(x: number, s: string, b: boolean): string {
  const a: unknown[] = [s, x, b, null, undefined, () => x, { x }];
  let out = "";
  if (typeof a[0] === "number") out += a[0] * 2;
  if (typeof a[0] === "string") out += a[0].toUpperCase();
  if (typeof a[1] === "string") out += a[1].length;
  if (typeof a[1] === "number") out += a[1] * 2;
  if (typeof a[2] === "number") out += a[2] + 1;
  if (typeof a[2] === "boolean") out += !a[2];
  if (typeof a[3] === "string") out += a[3].length;
  if (typeof a[4] === "number") out += a[4] + 1;
  if (typeof a[5] === "string") out += a[5].length;
  if (typeof a[5] === "function") out += "f";
  if (a[0] instanceof P) out += a[0].n;
  if (typeof a[6] === "object" && a[6] !== null && "x" in a[6]) out += a[6].x;
  return out;
}
console.log(kinds(4, "z", true));

// The narrowed type of an element is no reason to check a read that asks for no type
function tags(f: object | string): string {
  const a: (object | string)[] = [f];
  if (typeof a[0] === "object") return "object";
  return "rest " + typeof a[0];
}
console.log(tags(() => 0), tags("s"), tags({}));

function holes(ys: (number | string)[], ps: P[]): string {
  const a: (P | undefined)[] = [ps[5]];
  const b: (number | string | undefined)[] = [ys[0], ys[5]];
  return `${a[0] ?? "none"} ${a[0] === undefined} ${b[1] ?? "none"} ${typeof b[0] === "number" ? b[0] + 1 : b[0]}`;
}
console.log(holes([1], []));

function subclass(): number {
  const a: P[] = [new R(), new P()];
  return (a[0] instanceof R ? a[0].extra : -1) + (a[1] instanceof R ? a[1].extra : -1) + a[0]!.m();
}
console.log(subclass());
