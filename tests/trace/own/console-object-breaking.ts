// console.log line breaking of objects (breakLength 80, compact 3), like Node.
console.log({ alpha: "aaaaaaaaaa", beta: "bbbbbbbbbb", gamma: "cccccccccc", delta: "dddddddddd" });
console.log({ alpha: "aaaaaaaaaa", beta: "bbbbbbbbbb", gamma: "cccccccccc", delta: "dddddddddd", e: "eeeeeeeeee" });
console.log({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8, i: 9, j: 10, k: 11, l: 12, m: 13, n: 14, o: 15, p: 16 });
console.log({ list: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28] });
console.log({ nested: { inner: { x: 1, y: 2 }, other: { longKeyNameNumberOne: 1, longKeyNameNumberTwo: 2 } } });
console.log([{ id: 1, name: "one" }, { id: 2, name: "two" }, { id: 3, name: "three" }, { id: 4, name: "four" }]);
console.log({ text: "line1\nline2", t: "tab\there" });
const rows: { r: number; c: string }[] = [];
for (let i = 0; i < 8; i++) rows.push({ r: i, c: "c" + i });
console.log(rows);
console.log({ a: { b: { c: 1, d: 2 } }, e: [{ f: 1 }, { g: 2 }] });
