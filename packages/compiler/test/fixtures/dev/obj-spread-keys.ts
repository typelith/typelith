// Key order of object spread is source order: keys that are certainly written take places by first appearance, then are written in source order (later wins);
// object rest of an assignment pattern copies by the source's static type (also when the target is `{}`); Object.assign into a new object literal is like spread; method members are not copied.
const base = { b: 1, a: 2 };
const front = { c: 3, ...base };
const back = { ...base, c: 3 };
const over = { ...base, a: 9 };
console.log(Object.keys(front).join(), JSON.stringify(front), Object.keys(back).join(), JSON.stringify(over));
const src = { a: 1, b: 2, c: 3 };
let a = 0;
let others: {} = {};
({ a, ...others } = src);
console.log(a, JSON.stringify(others));
const merged = Object.assign({}, base, { y: 5 });
console.log(Object.keys(merged).join(), JSON.stringify(merged));
interface Greeter { name: string; greet(): string }
class GreeterC {
  name = "class";
  greet(): string { return "class " + this.name; }
}
const g: Greeter = { name: "literal", greet() { return "literal"; } };
const gc: Greeter = new GreeterC();
Object.assign(g, gc);
console.log(g.name, g.greet());
