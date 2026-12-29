// Exponentiation.
console.log(2 ** 10, 2 ** 0.5, 10 ** -2, (-2) ** 3, (-8) ** (1 / 3));
console.log(0 ** 0, 1 ** Infinity, 2 ** -1074, 2 ** 1024, 2 ** 1023);
console.log(Math.pow(3, 4), Math.pow(9, 0.5), Math.pow(-1, 0.5));
let p = 1;
for (let i = 0; i < 20; i++) p *= 3;
console.log(p, 3 ** 20, p === 3 ** 20);
let y = 3;
y **= 3;
console.log(y);
