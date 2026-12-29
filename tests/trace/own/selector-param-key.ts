// A key a function forwards from its parameter is bounded where the function is called (fe/assemble/open-keys.ts): a literal
// argument selects that member through a user wrapper and through a wrapper of the wrapper (unit test e2e-std-reachability: the
// other accessors are not kept). The accessors sit on an object literal.
const literal = {
  n: 4,
  get payload(): number { return this.n * 3; },
  get label(): string { return "vault" + this.n; },
  get extra(): number { return this.n + 100; },
};
function read(o: Record<string, unknown>, k: string): unknown {
  return Reflect.get<unknown>(o, k);
}
function readVia(o: Record<string, unknown>, k: string): unknown {
  return read(o, k);
}
const vault = literal as unknown as Record<string, unknown>;
console.log(read(vault, "payload"), readVia(vault, "label"), read(vault, "n"));
