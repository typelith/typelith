// The byte window of a typed array: every element size, a subclass that overrides the getters, and a detached buffer.
class Shifted extends Uint16Array {
  override get byteOffset(): number { return super.byteOffset + 1; }
  override get byteLength(): number { return super.byteLength * 10; }
}

function show(view: Uint8Array | Uint16Array | Int32Array | Float64Array): void {
  console.log(view.byteOffset, view.byteLength, view.length);
}

function showWords(view: Uint16Array): void {
  console.log(view.byteOffset, view.byteLength, view.length);
}

const buffer = new ArrayBuffer(64);
const views = [new Uint8Array(buffer, 1, 3), new Uint16Array(buffer, 4, 3), new Int32Array(buffer, 8), new Float64Array(buffer, 16, 2)];
const shifted = new Shifted(buffer, 4, 3);
for (const view of views) show(view);
show(shifted);
showWords(shifted);
// A buffer handed to a stream is detached.
new ReadableStream<Uint8Array>({ type: "bytes", start(c) { (c as ReadableByteStreamController).enqueue(new Uint8Array(buffer)); } });
for (const view of views) show(view);
showWords(shifted);
