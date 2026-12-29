// Observe the full uint32 length without writing the entire undefined suffix.
const a = new Array<number | undefined>(4294967295);
console.log(a.length, a[4294967294]);
a[100] = 7;
console.log(a[99], a[100], a.length);
const b = a.slice(95, 256);
console.log(b.length, b[5], b[160]);
a.copyWithin(100, 4294967294);
console.log(a[100], b[5]);
a.length = 2;
console.log(a.length, a[100]);
export {};
