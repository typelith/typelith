// The elements of a typed array are own enumerable properties: spread and Reflect.ownKeys see them.
function show(name: string, v: ArrayBufferView): void {
  const copy = { ...v as object };
  console.log(name, Object.keys(copy).join(), Object.values(copy).join(), Reflect.ownKeys(v).join() === Object.keys(v).join());
  console.log(name, JSON.stringify({ a: 1, ...v as object, b: 2 }));
}
const bytes = new Uint8Array([7, 8, 9, 10]);
show("u8", bytes);
show("offset", new Uint8Array(bytes.buffer, 1, 2));
show("f64", new Float64Array([1.5, -2]));
show("f32", new Float32Array(3));
show("empty", new Int32Array(0));
console.log(Reflect.ownKeys(bytes).join(), Object.keys({ ...new Int16Array([3, 4]) as object }).join());
(bytes as unknown as Record<string, unknown>)["tag"] = "t";
show("named", bytes);
