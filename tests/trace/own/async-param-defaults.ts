// An async function's parameter defaults / patterns run inside its body: a throw rejects the promise.
function boom(): number { throw new Error("default failed"); }
async function f(a: number = boom(), { b } = { b: 2 }): Promise<number> { return a + b; }
const p = f();
console.log("after call");
p.then((v) => console.log("value", v), (e) => console.log("rejected", (e as Error).message));
f(1).then((v) => console.log("ok", v));
async function g([x, y]: number[] = [3, 4], cb = (): number => x! + y!): Promise<number> { await null; return cb(); }
g().then((v) => console.log("g", v));
const arrow = async (n = boom()): Promise<number> => n;
arrow().catch((e) => console.log("arrow rejected", (e as Error).message));
class C { constructor(private k: number) {} async m(z = this.k * 2): Promise<number> { return z; } }
new C(5).m().then((v) => console.log("m", v));
