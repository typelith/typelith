// An out-of-bounds read and a write inside a call can reach checker-impossible branches.
function show(x: unknown): string { return String(x); }
function read(a: number[], i: number): string {
  const x = a[i];
  return x === undefined ? show(x) : show(x + 1);
}
let values: number[] | null = null;
function setValues(): void { values = [7]; }
setValues();
console.log(read([], 0), read([2], 0), values === null ? -1 : (values as number[]).length);
