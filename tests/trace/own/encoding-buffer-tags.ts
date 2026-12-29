const encoder = new TextEncoder();
const decoder = new TextDecoder();
function rendered(value: unknown): void { console.log(decoder.decode(encoder.encode(value))); }
rendered(new ArrayBuffer(0));
rendered(new DataView(new ArrayBuffer(0)));
class PoisonBuffer extends ArrayBuffer {
  override get byteLength(): number { throw new Error("length"); }
  get valueOf(): () => string { throw new Error("valueOf"); }
}
class PoisonView extends DataView {
  override get byteLength(): number { throw new Error("length"); }
  override get byteOffset(): number { throw new Error("offset"); }
  override get buffer(): ArrayBuffer { throw new Error("buffer"); }
  get valueOf(): () => string { throw new Error("valueOf"); }
}
rendered(new PoisonBuffer(0));
rendered(new PoisonView(new ArrayBuffer(0)));
let seen = "";
class ExplicitBuffer extends ArrayBuffer {
  toString(): string { seen += "string,"; return "explicit"; }
  valueOf(): string { seen += "unexpected value,"; return "bad"; }
}
rendered(new ExplicitBuffer(0));console.log(seen);
seen = "";
class ObjectView extends DataView {
  toString(): object { seen += "string,"; return {}; }
  valueOf(): string { seen += "value,"; return "utf8"; }
}
rendered(new ObjectView(new ArrayBuffer(0)));console.log(seen);
seen = "";
console.log(new TextDecoder(new ObjectView(new ArrayBuffer(0))).encoding, seen);
seen = "";
class UndefinedBuffer extends ArrayBuffer {
  get toString(): undefined { seen += "get string,"; return undefined; }
  valueOf(): string { seen += "value,"; return "utf8"; }
}
rendered(new UndefinedBuffer(0));console.log(seen);

const sentinel = new Error("toString");
class ThrowingBuffer extends ArrayBuffer {
  get toString(): undefined { throw sentinel; }
}
class ThrowingView extends DataView {
  get toString(): undefined { throw sentinel; }
}
for (const input of [new ThrowingBuffer(0), new ThrowingView(new ArrayBuffer(0))]) {
  try { rendered(input); } catch (error) { console.log(error === sentinel); }
}
