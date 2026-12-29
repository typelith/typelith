// A user wrapper that forwards its key parameter into Reflect.get, called with a key computed at run time: the key is
// unbounded at the call site, so every accessor of the live classes stays (fe/assemble/open-keys.ts). The accessors sit on an object literal.
const literal = {
  n: 4,
  get payload(): number { return this.n * 3; },
  get extra(): number { return this.n + 100; },
};
function read(o: Record<string, unknown>, k: string): unknown {
  return Reflect.get<unknown>(o, k);
}
function readVia(o: Record<string, unknown>, k: string): unknown {
  return read(o, k);
}
const vault = literal as unknown as Record<string, unknown>;
console.log(read(vault, "payload"), readVia(vault, ["ex", "tra"].join("")));
