class Cell {
  value: number;
  constructor(n: number) { this.value = n; }
}
function event(cell: Cell, factor: number): () => number {
  const p = { get current() { return cell.value; }, factor };
  return () => p.current * p.factor;
}
function pair(x: number): () => number {
  const p = { x, y: x + 1 };
  return () => p.x + p.y + p.x;
}
function choose(n: number): number {
  const a = { x: n };
  const b = new Cell(n);
  if (n < 0) a.x = -n;
  else b.value = n + 5;
  return a.x * b.value;
}
const cell = new Cell(2);
const read = event(cell, 4);
console.log(read(), pair(3)());
cell.value = 7;
console.log(read(), choose(2), choose(-3));
function loop(n: number): number {
  const state = { sum: 0 };
  for (let i = 0; i < n; i++) state.sum += i;
  return state.sum;
}
console.log(loop(0), loop(6));

// A width conversion hides y. Its later optional type cannot justify forwarding the stored string.
function acrossBlock(n: number): number {
  const raw = { x: n, y: "s" };
  const thin: { x: number } = raw;
  const wide: { x: number; y?: number } = thin;
  if (n < 0) return 0;
  return (wide.y ?? 0) + 1;
}
try {
  if (String(acrossBlock(1)) !== "s1") throw new Error("lost y");
} catch (e) {
  if (!(e instanceof TypeError)) throw e;
}
