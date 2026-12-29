// Small allocations must remain independent, zeroed and aligned across slab rollover and GC.
const buffers: ArrayBufferLike[] = [];
const views: DataView[] = [];
const sizes = [1, 7, 64, 255, 256, 257];
for (let i = 0; i < 6000; i++) {
  const n = sizes[i % sizes.length]!;
  const a = new Uint8Array(n);
  if (a.byteOffset !== 0 || a.buffer.byteLength !== n) throw new Error("public bounds");
  for (let j = 0; j < n; j++) if (a[j] !== 0) throw new Error("not zeroed");
  a[0] = i & 255;
  a[n - 1] = (i + 1) & 255;
  buffers.push(a.buffer);
  views.push(new DataView(a.buffer));
  // Odd-sized previous allocations must not misalign wider typed arrays.
  const wide = new Float64Array(2);
  wide[1] = i + 0.5;
  if (wide[0] !== 0 || wide[1] !== i + 0.5) throw new Error("alignment");
}
// External memory pressure collects old tokens; retained views must still pin their bytes.
for (let i = 0; i < 40; i++) {
  const pressure = new Uint8Array(1048576);
  pressure[0] = i;
}
let sum = 0;
for (let i = 0; i < views.length; i++) {
  const n = sizes[i % sizes.length]!;
  const v = views[i]!;
  if (v.buffer !== buffers[i] || v.byteLength !== n) throw new Error("view identity");
  if (i > 0 && v.buffer === buffers[i - 1]) throw new Error("shared identity");
  if (v.getUint8(n - 1) !== ((i + 1) & 255)) throw new Error("overlap or lifetime");
  if (n > 1 && v.getUint8(0) !== (i & 255)) throw new Error("overlap");
  sum += v.getUint8(0);
}
console.log("small buffers", views.length, sum, new ArrayBuffer(0).byteLength);
