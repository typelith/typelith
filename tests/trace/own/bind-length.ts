// Function.prototype.bind: the bound function's length is max(0, target.length - boundArgs.length) and its calls pass the
// arguments they really receive (ECMA-262 Function.prototype.bind steps 5-8 and [[Call]] of a bound function).
function add(a: number, b: number): number { return a + b; }
function three(a: number, b: number, c: number): number { return a * 100 + b * 10 + c; }
function withRest(a: number, ...rest: number[]): number { return a + rest.length; }
function withDefault(a: number, b: number = 7, c?: number): number { return a + b + (c ?? 0); }
const arrow = (x: number, y: number): number => x - y;

console.log(add.bind(null, 1).length, add.bind(null, 1)(2));
console.log(add.bind(null).length, add.bind(null)(3, 4));
console.log(add.bind(null, 1, 2).length, add.bind(null, 1, 2)());
console.log(three.bind(undefined, 1).length, three.bind(undefined, 1)(2, 3));
console.log(three.bind(undefined, 1, 2, 3).length);
console.log(withRest.bind(null).length, withRest.bind(null, 1)(2, 3, 4), withRest.bind(null, 1, 2)());
console.log(withDefault.bind(null).length, withDefault.bind(null, 1)(), withDefault.bind(null, 1)(2, 3));
console.log(arrow.bind(null, 10).length, arrow.bind(null, 10)(4));
const twice = add.bind(null, 1).bind(null, 2);
console.log(twice.length, twice());
const rest = (...xs: number[]): number => xs.length;
const f: (a: number, b: number) => number = rest;
const g = f.bind(null);
console.log(g.length, g(1, 2));
