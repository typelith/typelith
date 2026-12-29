// Spread arguments: rest-parameter callees, fixed parameters from tuples, push(...), apply, spread of iterables.
function sum(...xs: number[]): number { return xs.reduce((a, b) => a + b, 0); }
const nums = [1, 2, 3];
console.log(sum(...nums), sum(0, ...nums, 10), Math.max(...nums, -1));
function three(a: number, b: string, c?: boolean): string { return `${a}-${b}-${c}`; }
const tup: [number, string, boolean] = [1, "x", true];
console.log(three(...tup));
const tup2: [number, string] = [2, "y"];
console.log(three(...tup2));
const arr: number[] = [];
arr.push(...nums, ...new Set([7, 8]));
console.log(arr);
console.log(sum.apply(undefined, nums));
console.log([..."héllo"], [...new Map([[1, "a"]])]);

// a spread that may leave a defaulted or optional parameter unfilled
function plus(a: number, b = 1): number { return a + b; }
const none: number[] = [];
console.log(plus(0, ...none));
function both(a?: number): void;
function both(a: number, b: number): void;
function both(a?: number, b?: number): void { console.log(a, b); }
const two: number[] = [1, 2];
both(...two);
function either(a: number): void;
function either(a: number, b?: number): void;
function either(a: number, b?: number): void { console.log(a, b); }
const pair: [number, number?] = [1, 2];
either.apply(null, pair);
// a tuple that has grown is spread at its real length
const grown: [number, number] = [1, 2];
grown.push(3);
console.log([...grown, 9].join(","));
