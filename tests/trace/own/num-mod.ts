// The remainder operator follows the sign of the dividend and works on floats.
console.log(7 % 3, -7 % 3, 7 % -3, -7 % -3);
console.log(5.5 % 2, -5.5 % 2, 0.3 % 0.1, 10 % 2.5);
console.log(0 % 5, -0 % 5, 5 % 0, 5 % Infinity, Infinity % 5);
console.log(1e20 % 7, 2 ** 40 % 1000, 123456789 % 1000);
let count = 0;
for (let i = 0; i < 100; i++) {
  if (i % 7 === 3) count++;
}
console.log(count);
