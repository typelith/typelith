// Operator precedence and associativity.
console.log(2 + 3 * 4, (2 + 3) * 4, 2 * 3 + 4 * 5);
console.log(10 - 4 - 3, 10 - (4 - 3), 100 / 10 / 5, 100 / (10 / 5));
console.log(2 ** 3 ** 2, (2 ** 3) ** 2, -(2 ** 2));
console.log(1 + 2 << 3, 1 + (2 << 3), 5 & 3 | 8, 5 & (3 | 8));
console.log(7 % 4 * 3, 7 % (4 * 3), 1 - 2 * 3 % 4);
console.log(3 > 2 && 2 > 1, 1 < 2 === true, !(1 > 2) || false);
console.log(6 ^ 3 & 5, (6 ^ 3) & 5, ~5 + 1, -~5);
const x = 5;
console.log(x * -1, x - -1, - -x, +x + +x);
