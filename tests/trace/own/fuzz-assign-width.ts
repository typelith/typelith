// When Object.assign writes into a non-class-instance target, the rule is "every own enumerable property, in the source's
// key order, as in JS"; when the source's static type is a closed object type, t5 still writes member by member of the static type, so keys added at run time (wide objects, the other fields of class instances,
// methods of object literals) are dropped. Not fixed: switching to run-time keys (like spread) first needs the runtime to call the target's setter when writing by key, otherwise a literal target with a setter
// throws TypeError (see the fuzz2 receipt).
const big = { x: 1, y: 2 };
const small: { x: number } = big;
const t: Record<string, unknown> = { k: 0 };
Object.assign(t, small);
console.log(Object.keys(t).join(","), JSON.stringify(t));
const o2 = { k: 1, f(): number { return 5; } };
const q: Record<string, unknown> = {};
Object.assign(q, o2);
console.log(Object.keys(q).join(","));
const tgt = { set s(v: number) { log.push("set" + v); }, t: 0 };
const log: string[] = [];
Object.assign(tgt, { s: 4, t: 9 });
console.log(tgt.t, log.join(","));
