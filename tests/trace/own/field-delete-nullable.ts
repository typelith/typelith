// @deviation: #56 — A class field whose declared type excludes undefined (a required `T | null` too) is non-configurable: Reflect.deleteProperty returns false and `delete` throws TypeError (as strict mode does for a non-configurable property), so a read keeps its declared type. A re-added optional field keeps its declared place. Node deletes such a field and later reads give undefined, outside `string | null`.
class Box {
  constructor(public id: number) {}
}

class C {
  s: string = "s";
  n: string | null = "n";
  nn: string | null = null;
  u: string | undefined = "u";
  o?: string = "o";
  bn: Box | null = new Box(1);
  bu: Box | undefined = new Box(2);
}

const c = new C();
const view = c as unknown as Record<string, unknown>;
for (const k of ["s", "n", "nn", "u", "o", "bn", "bu"]) {
  let how: string;
  try {
    how = String(delete view[k]);
  } catch (e) {
    how = e instanceof TypeError ? "TypeError" : "other";
  }
  console.log(k, how, Object.hasOwn(c, k));
}
console.log(Reflect.deleteProperty(c, "n"), Reflect.deleteProperty(c, "bn"), Reflect.deleteProperty(c, "nn"));

// The reads keep their declared types: `string | null` is a string or null, never undefined.
const n = c.n;
console.log(n === null ? "null" : n.length, c.nn === null ? "null" : typeof c.nn, c.bn === null ? "null" : c.bn.id);
console.log(c.u === undefined ? "gone" : c.u, c.o ?? "gone", c.bu === undefined ? "gone" : c.bu.id);
console.log(Object.keys(c).join(","), JSON.stringify(c));

// Writing a deleted optional field puts the key back into its declared slot: static objects enumerate in TypeInfo slot
// order (Node appends a re-added key at the end).
c.u = "again";
c.bu = new Box(3);
console.log(Object.keys(c).join(","), c.u, c.bu.id);

