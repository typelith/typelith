// boundary argument sweep: TypedArray / ArrayBuffer / DataView × boundary arguments
const B: number[] = [0, 1, 2, 3, 4, 5, 8, 9, -1, -2, -5, -6, 0.5, 1.9, -0.5, NaN, Infinity, -Infinity, 4294967295, 4294967296, 2147483647, 2147483648, -2147483648, -2147483649, 1e21];
function show(label: string, f: () => string): void {
  let r: string;
  try { r = f(); } catch (e) { r = "!" + (e instanceof Error ? e.name : "throw"); }
  console.log(label + " " + r);
}
function u8(): Uint8Array { return new Uint8Array([10, 20, 30, 40, 50]); }
function f64(): Float64Array { return new Float64Array([1.5, 2.5, 3.5, 4.5, 5.5]); }
function i32(): Int32Array { return new Int32Array([1, -2, 3, -4, 5]); }
for (const x of B) {
  show("idx " + x, (): string => String(u8()[x]) + "|" + String(f64()[x]) + "|" + String(u8().at(x)));
  show("write " + x, (): string => { const a = u8(); a[x] = 7; const b = f64(); b[x] = 7; return a.join(",") + "|" + b.join(","); });
  show("store " + x, (): string => { const a = u8(); a[0] = x; const c = i32(); c[0] = x; const d = new Uint8ClampedArray(1); d[0] = x; const e = new Int16Array(1); e[0] = x; const g = new Float32Array(1); g[0] = x; return String(a[0]) + "|" + String(c[0]) + "|" + String(d[0]) + "|" + String(e[0]) + "|" + String(g[0]); });
  show("sub1 " + x, (): string => u8().subarray(x).join(",") + "|" + f64().slice(x).join(","));
  show("fill1 " + x, (): string => u8().fill(1, x).join(",") + "|" + i32().fill(x).join(","));
  show("search " + x, (): string => String(u8().indexOf(30, x)) + String(u8().lastIndexOf(30, x)) + String(u8().includes(30, x)));
  show("set " + x, (): string => { const a = u8(); a.set([1, 2], x); return a.join(","); });
  show("setTA " + x, (): string => { const a = f64(); a.set(new Float64Array([9, 8, 7]), x); return a.join(","); });
  show("with " + x, (): string => u8().with(x, 99).join(","));
  if (x < 1000 || x !== x) {
    show("new " + x, (): string => String(new Uint8Array(x).length) + "|" + String(new Float64Array(x).length));
    show("buf " + x, (): string => String(new ArrayBuffer(x).byteLength));
  }
  show("view1 " + x, (): string => String(new Uint8Array(new ArrayBuffer(8), x).length));
  show("view1w " + x, (): string => String(new Int32Array(new ArrayBuffer(8), x).length));
  show("dv get " + x, (): string => { const d = new DataView(new ArrayBuffer(8)); d.setUint8(3, 200); return String(d.getUint8(x)) + "|" + String(d.getInt32(x)) + "|" + String(d.getFloat64(x)) + "|" + String(d.getUint16(x, true)); });
  show("dv set " + x, (): string => { const b = new ArrayBuffer(8); const d = new DataView(b); d.setInt16(x, 513); d.setFloat32(0, x); return new Uint8Array(b).join(","); });
  show("abslice1 " + x, (): string => String(new ArrayBuffer(8).slice(x).byteLength));
  for (const y of B) {
    show("sub " + x + " " + y, (): string => u8().subarray(x, y).join(",") + "|" + f64().slice(x, y).join(",") + "|" + String(new ArrayBuffer(8).slice(x, y).byteLength));
    show("fill " + x + " " + y, (): string => u8().fill(1, x, y).join(",") + "|" + f64().fill(0, x, y).join(","));
    show("copyWithin " + x + " " + y, (): string => u8().copyWithin(x, y).join(",") + "|" + i32().copyWithin(1, x, y).join(","));
    show("view " + x + " " + y, (): string => String(new Uint8Array(new ArrayBuffer(8), x, y).length) + "|" + String(new DataView(new ArrayBuffer(8), x, y).byteLength));
    show("subsub " + x + " " + y, (): string => { const s = u8().subarray(1, 4); return s.subarray(x, y).join(",") + "|" + String(s[x]) + "|" + s.fill(3, x, y).join(","); });
  }
}
