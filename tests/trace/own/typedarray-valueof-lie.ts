// An object with valueOf written into a Uint8Array through `as unknown as number`. V8JS does ToNumber on write
// (calls valueOf); our `as` is a checked conversion, the object is not a number and it throws TypeError.
const u = new Uint8Array(4);
u[0] = 7;
console.log(u[0]);
let seen = '';
class Value { valueOf(): number { seen += 'value '; return 257; } }
const value = new Value();
const result: unknown = (u[1] = value as unknown as number);
console.log(result === value, seen, u[1]);
