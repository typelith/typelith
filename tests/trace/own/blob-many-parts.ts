// A Blob that grew by being put into the next one, as a recorder does; slices of slices keep their place. test/cases/blob-deep.mjs goes deeper: Node 26 crashes there.
let grown = new Blob([]);
const N = 300;
for (let i = 0; i < N; i++) grown = new Blob([grown, String(i % 10)]);
const text = await grown.text();
console.log(grown.size, text.length, text.slice(0, 12), text.slice(-12), await grown.slice(-5).text());

const part = new Blob(["abc", new Uint8Array([68, 69]), new Blob([]), new Blob(["fgh"]).slice(1)]);
const all = "abcDEgh";
const nested = new Blob([part.slice(1, -1), "|", part, part.slice(-3, -1), part.slice(5, 2), new Blob([part, part]).slice(6, 9)]);
console.log(await part.text(), await nested.text(), nested.size);
for (const [from, to] of [[0, 7], [1, 3], [-4, -1], [2, 100], [-100, 4], [6, 6]] as const) {
  console.log(from, to, await nested.slice(from, to).text() === (await nested.text()).slice(from, to), await part.slice(from, to).text() === all.slice(from, to));
}

const block = new Blob([new Uint8Array(40000).fill(1)]);
const many = new Blob([...new Array<Blob>(50).fill(block), "end"]);
let read = 0, sum = 0, last = 0;
for await (const chunk of many.stream()) { read += chunk.length; for (let i = 0; i < chunk.length; i++) sum += chunk[i]!; last = chunk[chunk.length - 1]!; }
console.log(read === many.size, sum, last);
