// Basic arithmetic on integers and floats.
const a = 7;
const b = 3;
console.log(a + b, a - b, a * b, a / b);
console.log(b - a, -a * b, a / -b);
console.log(0.1 + 0.2, 1.5 * 4, 10 / 4, 1 / 8);
console.log(1e3 + 1, 2.5e-3 * 2, 123456789 * 1000);
let x = 1;
for (let i = 0; i < 10; i++) {
  x = x * 3 + 1;
}
console.log(x);
console.log(Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER);
console.log(9007199254740992 + 1, 2 ** 53 + 2);
