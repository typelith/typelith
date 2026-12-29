// BYOB transfers synchronously, inside ToNumber.
function detach(b: ArrayBuffer): void {
  const stream = new ReadableStream({ type: "bytes", start(c) { c.close(); } });
  void stream.getReader({ mode: "byob" }).read(new Uint8Array(b));
}
class Operand {
  readonly label: string;
  readonly buffer: ArrayBuffer | undefined;
  constructor(label: string, buffer?: ArrayBuffer) {
    this.label = label;
    this.buffer = buffer;
  }
  valueOf(): number {
    console.log(this.label);
    if (this.buffer !== undefined) detach(this.buffer);
    return 0;
  }
}
function probe(run: (a: Int32Array, v: Operand) => unknown): void {
  const b = new ArrayBuffer(4);
  try {
    console.log(run(new Int32Array(b), new Operand("detach", b)));
  } catch (error) {
    console.log((error as Error).name, b.byteLength);
  }
}
probe((a, v) => Atomics.wait(a, v, 0, 0));
probe((a, v) => Atomics.waitAsync(a, v, 0, 0));
probe((a, v) => Atomics.store(a, 1, v));
probe((a, v) => Atomics.load(a, v));
probe((a, v) => Atomics.store(a, 0, v));
probe((a, v) => Atomics.add(a, 0, v));
probe((a, v) => Atomics.compareExchange(a, 0, v, new Operand("replacement")));
probe((a, v) => Atomics.compareExchange(a, 0, new Operand("expected"), v));
probe((a, v) => Atomics.notify(a, 0, v));
