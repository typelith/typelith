// An early exit closes a generator or a user iterator; an iterator of an array, a string, a Map or a Set has no return()
// and goes on where the loop stopped.
function rest(name: string, open: () => IterableIterator<unknown>): void {
  const broken = open();
  for (const v of broken) { console.log(name, v); break; }
  console.log(name, "after break", JSON.stringify([...broken]));
  const thrown = open();
  try { for (const v of thrown) throw new Error(String(v)); } catch (e) { console.log(name, "threw", (e as Error).message); }
  console.log(name, "after a throw", JSON.stringify(thrown.next()));
  const taken = open();
  const [first] = taken;
  console.log(name, "after a pattern", first, JSON.stringify(taken.next()));
  const outer = (): unknown => { for (const v of taken) return v; return "none"; };
  console.log(name, "after a return", outer(), JSON.stringify([...taken]), JSON.stringify(taken.next()));
}
rest("array", () => [10, 20, 30, 40].values());
rest("keys", () => [10, 20, 30, 40].keys());
rest("entries", () => ["a", "b", "c", "d"].entries());
rest("string", () => "abcd"[Symbol.iterator]());
rest("map", () => new Map([[1, "x"], [2, "y"], [3, "z"], [4, "w"]]).entries());
rest("map values", () => new Map([[1, "x"], [2, "y"], [3, "z"], [4, "w"]]).values());
rest("set", () => new Set([1, 2, 3, 4]).values());
rest("generator", function* () {
  try { yield 1; yield 2; yield 3; yield 4; } finally { console.log("generator closed"); }
});

// statically known iterators
const it = [10, 20].values();
for (const v of it) { console.log(v); break; }
console.log(it.next().value, it.next().done);
const header = new Map([["h", 1], ["a", 2], ["b", 3]]).entries();
const [head] = header;
console.log(head);
for (const [k, v] of header) console.log(k, v);
const pairs = [["a", 1], ["b", 2], ["c", 3]] as [string, number][];
const source = pairs.values();
console.log(new Map(source).size, source.next().done);
