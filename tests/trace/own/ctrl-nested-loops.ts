// Nested loops: multiplication table and triangle.
for (let i = 1; i <= 5; i++) {
  let row = "";
  for (let j = 1; j <= 5; j++) {
    const p = i * j;
    row += (p < 10 ? " " : "") + `${p} `;
  }
  console.log(row);
}
for (let i = 1; i <= 4; i++) {
  console.log(" ".repeat(4 - i) + "*".repeat(2 * i - 1));
}
let count = 0;
for (let a = 0; a < 10; a++)
  for (let b = 0; b < 10; b++)
    for (let c = 0; c < 10; c++) if (a + b + c === 9) count++;
console.log(count);
