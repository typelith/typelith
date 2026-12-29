// Variable-length decimal fields and a mixture of empty, ASCII and wide operands.
const labels = ["", "left", "右", "longer"];
let sum = 0;
for (let i = 0; i < 100000; i++) {
  const key = labels[i & 3]! + ":" + labels[(i + 1) & 3]!;
  const row = `[${i}] ${key}=${i & 255}`;
  sum += row.length + row.charCodeAt(row.length - 1);
}
console.log(sum);
