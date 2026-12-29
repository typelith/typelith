// One open-key site must preserve own accessors, misses and mutable closure state.
function read(o: Record<string, unknown>, key: string): unknown {
  return o[key];
}
let hits = 0;
const literal = { get value() { return ++hits; }, method() { return 7; } };
const dict: Record<string, unknown> = {};
dict["value"] = 12;
console.log(read(literal, "value"), hits, typeof read(literal, "method"));
console.log(read(dict, "value"), read(dict, "missing"));
delete dict["value"];
console.log(read(dict, "value"));

function counter() {
  let n = 0;
  return () => ++n;
}
function invoke(f: unknown) {
  try { console.log((f as () => number)()); } catch (e) { console.log((e as Error).name); }
}
function member(o: unknown) {
  try { console.log((o as { run: () => number }).run()); } catch (e) { console.log((e as Error).name); }
}
const next = counter();
invoke(next);
member({ run: next });
for (const bad of [1, {}, undefined]) {
  invoke(bad);
  member({ run: bad });
}
invoke(next);
