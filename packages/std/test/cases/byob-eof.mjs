// A read into the caller's own buffer (BYOB) ends when a Blob or standard input does.
import assert from "node:assert/strict";
import { it } from "node:test";

const show = `
const show = (r: ReadableStreamReadResult<Uint8Array>) => JSON.stringify([r.done, r.value === undefined ? null : [...r.value]]);`;
const blobs = {
  "empty": `
    const r = new Blob([]).stream().getReader({ mode: "byob" });
    const read = r.read(new Uint8Array(8));
    await r.closed;
    console.log(show(await read));`,
  "to-the-end": `
    const r = new Blob(["abc"]).stream().getReader({ mode: "byob" });
    for (;;) { const got = await r.read(new Uint8Array(2)); console.log(show(got)); if (got.done) break; }`,
  "short-of-min": `
    const r = new Blob(["a"]).stream().getReader({ mode: "byob" });
    console.log(show(await r.read(new Uint8Array(4), { min: 2 })));
    await r.closed;`,
  "several-reads": `
    const r = new Blob(["ab"]).stream().getReader({ mode: "byob" });
    const reads = [r.read(new Uint8Array(4)), r.read(new Uint8Array(4)), r.read(new Uint8Array(4))];
    for (const got of await Promise.all(reads)) console.log(show(got));`,
  "default-reader": `
    const r = new Blob(["ab"]).stream().getReader();
    console.log(show(await r.read()), (await r.read()).done);`,
};
const stdin = `
    const r = stdin().getReader({ mode: "byob" });
    let text = "";
    for (;;) { const got = await r.read(new Uint8Array(4)); if (got.done) break; text += new TextDecoder().decode(got.value); }
    await r.closed;
    console.log(text);`;
const program = (body, head = "") => `${head}${show}\nexport async function run() {${body}\n}\n`;
export const cases = {
  ...Object.fromEntries(Object.entries(blobs).map(([name, body]) => ["byob-" + name, program(body)])),
  "byob-stdin": program(stdin, 'import { stdin } from "lith:process";'),
};

export function tests(c) {
  for (const name of Object.keys(blobs)) it(`BYOB, Blob, ${name}: as Node`, () => {
    const node = c.node("byob-" + name), lith = c.spawn("byob-" + name, { timeout: 20000 });
    assert.deepEqual([lith.status, lith.stdout], [0, node], lith.stderr);
    assert.notEqual(node, "");
  });
  for (const input of ["", "hello, world"]) it(`BYOB, standard input of ${input.length} bytes`, () => {
    const r = c.spawn("byob-stdin", { input, timeout: 20000 });
    assert.deepEqual([r.status, r.stdout], [0, input + "\n"], r.stderr);
  });
}
