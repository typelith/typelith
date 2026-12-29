// The first child's toJSON must run before the next getter and field read.
const shared = {
  toJSON(k: string): number {
    console.log("toJSON", k);
    parent.b++;
    return parent.b;
  },
};
const parent = {
  a: shared,
  get later(): number { console.log("get", this.b); return this.b; },
  b: 1,
  again: shared,
};
console.log(JSON.stringify(parent));

const graph: Record<string, unknown> = {};
graph["first"] = { toJSON(): number { graph["added"] = 3; return 1; } };
const leaf = { x: 2 };
graph["left"] = leaf;
graph["right"] = leaf;
console.log(JSON.stringify(graph));
console.log(Object.keys(graph).join(","));

const cycle = JSON.parse('{"self":0}', function (this: unknown, k, v) {
  return k === "self" ? this : v;
});
try {
  console.log(JSON.stringify(cycle));
} catch (e) {
  console.log("cycle", e instanceof TypeError);
}
