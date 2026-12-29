const a: number[] = [];
const x = a[0] ?? null;
console.log(x);
const rows: { prop: number }[] = [];
console.log(rows[0]?.prop);
console.log(rows[0] ?? null);
a.push(0);
rows.push({ prop: 42 });
console.log(a[0] ?? 99, rows[0]?.prop);

// A handler-shared slot retains its declared union even when TS narrows the read.
function guarded(items: { prop: number }[]): void {
  let first: { prop: number } | undefined;
  try {
    first = items[0];
    console.log(first ?? null);
    console.log(first?.prop);
  } finally {
    console.log(first === undefined);
  }
}
guarded([]);
