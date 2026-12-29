// push / pop.
const xs: number[] = [];
console.log(xs.push(1), xs.push(2, 3), xs.length);
console.log(xs.pop(), xs.pop(), xs.length, xs.join(","));
console.log(xs.pop(), xs.pop(), xs.length);
const stack: string[] = [];
for (const c of "abcde") stack.push(c);
let out = "";
while (stack.length > 0) out += stack.pop();
console.log(out);
const big: number[] = [];
for (let i = 0; i < 10000; i++) big.push(i);
let s = 0;
while (big.length > 0) s += big.pop()!;
console.log(s);
