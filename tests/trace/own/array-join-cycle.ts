// join and toString of an array that holds itself: where it is met again it is the empty string.
const a: unknown[] = ["x"];
a.push(a);
console.log(JSON.stringify([a.join("|"), String(a), a.toString(), `${a}`]));
const b: unknown[] = [1], c: unknown[] = [b, 2];
b.push(c);
console.log(JSON.stringify([b.join("-"), c.join("-")]));
const only: unknown[] = [];
only.push(only);
console.log(JSON.stringify(only.join()));
const shared = ["s", "t"];
console.log([shared, shared, [shared]].join(";"));
const inside: unknown[] = ["i"];
inside.push({ toString: (): string => "(" + inside.join("/") + ")" }, "j");
console.log(inside.join("/"));
let fail = true;
const thrower: unknown[] = ["k", { toString(): string { if (fail) throw new Error("once"); return "l"; } }];
try { thrower.join(); } catch (e) { console.log((e as Error).message); }
fail = false;
console.log(thrower.join(), a.join("+"));
