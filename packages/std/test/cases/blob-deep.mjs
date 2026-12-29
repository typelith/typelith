// A Blob put into the next one many times over is read without recursing. Node 26 itself crashes at this depth.
import assert from "node:assert/strict";
import { it } from "node:test";

export const cases = { "blob-deep": `
export async function run() {
  let shared = new Blob([]);
  for (let i = 0; i < 40; i++) shared = new Blob([shared, shared]);
  const copy = structuredClone(shared);
  if (!(copy instanceof Blob) || copy === shared) throw new Error("shared Blob was not cloned");
  let grown = new Blob([]);
  for (let i = 0; i < 100000; i++) grown = new Blob([grown, String(i % 10)]);
  const text = await structuredClone(grown).text();
  let nested = grown;
  for (let i = 0; i < 100000; i++) nested = new Blob([nested]);
  // A local scheme reaches the file-range check before rejecting the POST.
  try { await fetch("asset://test/deep", { method: "POST", body: nested }); }
  catch (e) { if (!(e instanceof TypeError)) throw e; }
  console.log(grown.size, text.length, text.slice(0, 12), text.slice(-12), await grown.slice(-5).text());
}
` };
export function tests(c) {
  it("a deeply nested Blob is read", () => {
    assert.equal(c.run("blob-deep"), "100000 100000 012345678901 890123456789 56789\n");
  });
}
