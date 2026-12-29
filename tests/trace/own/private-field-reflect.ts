// `#x` fields are not properties: invisible to reflection (Object.keys, JSON, console.log).
class P { #x: number = 1; y: number = 2; get x(): number { return this.#x; } }
class Q extends P { #x: number = 3; z: number = 4; get qx(): number { return this.#x; } }
const q = new Q();
console.log(new P(), Object.keys(new P()), JSON.stringify(new P()));
console.log(q, Object.keys(q), JSON.stringify(q), q.x, q.qx);
console.log(Object.values(q), Object.entries(q), { ...q });
