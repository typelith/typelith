// Conway's game of life on a small torus.
const W = 12;
const H = 10;
function makeGrid(): boolean[][] {
  const g: boolean[][] = [];
  for (let y = 0; y < H; y++) {
    const row: boolean[] = [];
    for (let x = 0; x < W; x++) row.push(false);
    g.push(row);
  }
  return g;
}
let grid = makeGrid();
const glider = [[1, 0], [2, 1], [0, 2], [1, 2], [2, 2]];
for (const [x, y] of glider) grid[y!]![x!] = true;
const blinker = [[8, 6], [9, 6], [10, 6]];
for (const [x, y] of blinker) grid[y!]![x!] = true;
function neighbors(g: boolean[][], x: number, y: number): number {
  let n = 0;
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      if (g[(y + dy + H) % H]![(x + dx + W) % W]) n++;
    }
  return n;
}
function step(g: boolean[][]): boolean[][] {
  const next = makeGrid();
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const n = neighbors(g, x, y);
      next[y]![x] = g[y]![x] ? n === 2 || n === 3 : n === 3;
    }
  return next;
}
function show(g: boolean[][]): string {
  return g.map((row) => row.map((c) => (c ? "#" : ".")).join("")).join("\n");
}
function population(g: boolean[][]): number {
  let p = 0;
  for (const row of g) for (const c of row) if (c) p++;
  return p;
}
console.log(show(grid));
for (let gen = 1; gen <= 30; gen++) {
  grid = step(grid);
  if (gen % 10 === 0) {
    console.log(`gen ${gen} pop ${population(grid)}`);
    console.log(show(grid));
  }
}
