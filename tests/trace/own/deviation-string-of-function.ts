// @deviation: #69 — the text of a function is a fixed one, not its source
function named(): number { return 1; }
const arrow = (x: number): number => x;
class C { m(): void {} }
console.log(String(named), `${arrow}`, "" + new C().m);
