// A TransformStream that has ended lets go of the transformer and what it holds, although the stream itself is kept.
import assert from "node:assert/strict";
import { it } from "node:test";

export const cases = { "transformer-release": `
const kept: TransformStream<string, string>[] = [];
async function make(how: string): Promise<WeakRef<object>> {
  const transformer = {
    seen: 0,
    transform(chunk: string, c: TransformStreamDefaultController<string>): void { this.seen++; if (chunk === "bad") throw new Error("bad"); c.enqueue(chunk); },
    flush(c: TransformStreamDefaultController<string>): void { c.enqueue("seen " + this.seen); },
    cancel(): void { this.seen = -1; },
  };
  const stream = new TransformStream<string, string>(transformer);
  kept.push(stream);
  const writer = stream.writable.getWriter(), reader = stream.readable.getReader();
  writer.closed.catch(() => {});
  if (how === "close") {
    void writer.write("a");
    void writer.close();
    for (;;) { const { done, value } = await reader.read(); if (done) break; console.log(value); }
  } else if (how === "cancel") {
    await reader.cancel("enough");
  } else {
    writer.write("bad").catch(() => {});
    try { await reader.read(); } catch (e) { console.log((e as Error).message); }
  }
  return new WeakRef<object>(transformer);
}
export async function run() {
  for (const how of ["close", "cancel", "error"]) {
    const ref = await make(how);
    await new Promise<void>((done) => setTimeout(done, 0));
    console.log(how, ref.deref() === undefined ? "released" : "held", kept.length);
  }
}
` };
export function tests(c) {
  it("a transform stream that ended lets go of its transformer", () => {
    assert.equal(c.run("transformer-release"), "a\nseen 1\nclose released 1\ncancel released 2\nbad\nerror released 3\n");
  });
}
