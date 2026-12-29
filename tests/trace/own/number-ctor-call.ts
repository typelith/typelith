// The fast path of Number(x) (ToNumber directly on primitives) and the out-of-line slow path (ToPrimitive of objects, bigint) keep the same semantics.
// Each group sits in a function with several Number() call sites so the inlined form is what runs.
class WithValueOf {
  valueOf(): number { return 42; }
}
class WithToString {
  toString(): string { return " 3.5 "; }
}
class BigValueOf {
  valueOf(): bigint { return 12n; }
}
class StringValueOf {
  valueOf(): string { return "0x1f"; }
}
class BoolValueOf {
  valueOf(): boolean { return true; }
}
class Plain {
  tag = 1;
}

function primitives(a: string, b: string, c: string, d: number, e: boolean, f: boolean): string {
  return [Number(a), Number(b), Number(c), Number(d), Number(e), Number(f)].join(" ");
}

function wide(x: unknown, y: unknown, z: unknown): string {
  return String(Number(x)) + " " + String(Number(y)) + " " + String(Number(z));
}

function bigs(a: bigint, b: bigint, c: bigint, d: bigint): string {
  return [Number(a), Number(b), Number(c), Number(d)].join(" ");
}

function show(n: number): string {
  if (n !== n) return "NaN";
  return String(n);
}

function noArg(): string {
  return show(Number()) + " " + show(Number(undefined)) + " " + show(Number(null));
}

function main(): void {
  console.log(primitives("12", "  -4.25\n", "", 7.5, true, false));
  console.log(primitives("0x10", "0b101", "0o17", -0, false, true));
  console.log(primitives("1e3", "Infinity", "-Infinity", NaN, true, true));
  console.log(primitives("abc", "1_000", "12px", 1 / 0, false, false));
  console.log(wide(undefined, null, "  "));
  console.log(wide(1n, -1n, 0n));
  console.log(wide(new WithValueOf(), new WithToString(), new BigValueOf()));
  console.log(wide(new StringValueOf(), new BoolValueOf(), new Plain()));
  console.log(wide([], [5], [1, 2]));
  console.log(wide(true, "-0", 2.5));
  console.log(bigs(1n, -12345678901234567890n, 9007199254740993n, 2n ** 64n));
  console.log(bigs(2n ** 200n, -(2n ** 63n), 18446744073709551615n, -9007199254740995n));
  console.log(noArg());
}

main();
