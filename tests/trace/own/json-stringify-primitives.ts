// JSON.stringify of primitive values: numbers (non-finite -> null, -0 -> 0), strings, booleans, null.
console.log(JSON.stringify(1), JSON.stringify(-0), JSON.stringify(0.1), JSON.stringify(1e21), JSON.stringify(1e-7));
console.log(JSON.stringify(NaN), JSON.stringify(Infinity), JSON.stringify(-Infinity));
console.log(JSON.stringify(123456789012345680000), JSON.stringify(5e-324), JSON.stringify(-1.5));
console.log(JSON.stringify(true), JSON.stringify(false), JSON.stringify(null));
console.log(JSON.stringify("plain"), JSON.stringify(""), JSON.stringify("it's"));
const n: number = 42;
const s: string = JSON.stringify(n);
console.log(s.length, s + "!");
