// An interface without members is the non-nullish top type, like `{}`: numbers, booleans and strings inhabit it.
interface Empty {}
interface AlsoEmpty extends Empty {}
function id(x: Empty): Empty { return x; }
function fromUnknown(x: unknown): Empty { return id(x as Empty); }
function also(x: AlsoEmpty): Empty { return x; }
console.log(id(42), id("s"), id(true), fromUnknown(1.5), also(7), also("t"));
const held: Empty[] = [1, "two", false, { three: 3 }, [4]];
console.log(held.length, typeof held[0], typeof held[1], typeof held[2], typeof held[3], Array.isArray(held[4]));
class Box { v: Empty = 0; set(x: Empty): void { this.v = x; } }
const b = new Box();
console.log(b.v ? "truthy" : "falsy");
b.set("x");
console.log(b.v ? "truthy" : "falsy", typeof b.v, String(b.v));
function truthy(x: Empty): string { return x ? "t" : "f"; }
console.log(truthy(0), truthy(""), truthy(false), truthy(1), truthy({}));
const viaTop: {} = id(3);
const back: Empty = viaTop;
console.log(back === 3, typeof back);
