// Index writes, including appending at a[length].
const a = [1, 2, 3];
a[0] = 100;
a[a.length] = 4;
a[a.length] = 5;
console.log(a.join(","), a.length);
a.length = 2;
console.log(a.join(","), a.length);
const grid: number[] = [];
for (let i = 0; i < 5; i++) grid[i] = i * 2;
console.log(grid.join(" "));
const sw = [1, 2];
const t = sw[0]!;
sw[0] = sw[1]!;
sw[1] = t;
console.log(sw[0], sw[1]);
