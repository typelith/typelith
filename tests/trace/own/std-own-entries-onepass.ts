// RE-4: JSON.stringify, object spread of a non-closed source and object rest take the members in one runtime pass.
class P { x = 1; y = "two"; z: number[] = [3]; }
class Q extends P { w = { deep: true, list: [1, { k: null }] }; }
const q = new Q();
console.log(JSON.stringify(q), JSON.stringify([q, { a: q }], null, 2));
const dict: Record<string, unknown> = {};
dict["b"] = 1; dict["10"] = "ten"; dict["a"] = undefined; dict["c"] = () => 1; dict["d"] = new Date(0);
console.log(JSON.stringify(dict), JSON.stringify(dict, null, "\t"), JSON.stringify(dict, ["d", "b"]));
console.log(JSON.stringify(dict, (k, v) => (typeof v === "number" ? v + 1 : v)));
console.log(JSON.stringify({ toJSON() { return { t: 1 }; } }), JSON.stringify({ a: { toJSON() { return "x"; } }, b: 2 }));
const spread = { ...q, extra: 1 };
console.log(JSON.stringify(spread), Object.keys(spread).join());
const sd: Record<string, unknown> = { ...dict, m: 1 };
console.log(Object.keys(sd).join(), sd["10"]);
const { x, ...rest } = q;
console.log(x, JSON.stringify(rest));
const { b, ...rest2 } = dict;
console.log(b, Object.keys(rest2).join());
