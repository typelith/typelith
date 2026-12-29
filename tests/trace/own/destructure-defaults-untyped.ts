// Destructuring defaults over values whose type has no such member ({}).
for (const { x = 5 } of [{}]) console.log(x);
const [{ y = 6 } = {}] = [];
console.log(y);
function f({ a = 1, b = "b" } = {}): string { return `${a}${b}`; }
console.log(f(), f({ a: 2 }));
const { z = 9 } = {};
console.log(z);
