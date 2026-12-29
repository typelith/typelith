// fuzz2 (fuzz-mir.mjs receivers family, 18 seeds such as 2): object spread and object rest copy by the run-time own enumerable keys
// (ECMA-262 CopyDataProperties). A source whose static type is a closed object type can have more own keys at run time (wide objects under structural subtyping and the other fields
// of class instances) as well as object literal methods (enumerable own properties); copying member by member of the static type would drop them.
class C { x = 1; y = 2; m(): number { return 3; } }
const c: { x: number } = new C();
console.log(Object.keys({ ...c }).join(","));
const big = { x: 1, y: 2 };
const small: { x: number } = big;
console.log(Object.keys({ ...small }).join(","), JSON.stringify({ ...small }));
const o2 = { k: 1, f(): number { return 5; } };
const sp = { ...o2 };
console.log(Object.keys(sp).join(","), sp.f());
const pair: { x: number; y: number } = { x: 1, y: 2 };
const wide: { x: number } = pair;
const { x, ...r } = wide;
console.log(x, Object.keys(r).join(","));
const { k, ...r2 } = o2;
console.log(k, Object.keys(r2).join(","), r2.f());
