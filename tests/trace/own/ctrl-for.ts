// Classic for loops in various shapes.
let s = "";
for (let i = 0; i < 5; i++) s += `${i}`;
console.log(s);
for (let i = 10; i > 0; i -= 3) console.log(i);
let total = 0;
for (let i = 0, j = 10; i < j; i++, j--) total += i * j;
console.log(total);
let k = 0;
for (; k < 3; ) k++;
console.log(k);
let m = 0;
for (;;) {
  m += 2;
  if (m >= 9) break;
}
console.log(m);
for (let i = 0; i < 3; i++) {
  for (let j = 0; j < i; j++) {
    console.log(i, j);
  }
}
