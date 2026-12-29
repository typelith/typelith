// When the i64 field of a runtime internal class (base of BufferState / ViewState: the address of the bytes) shares its name with a user object field, reads by name still compile and run
// (dispatch reads undefined when it finds these fields by name; user code cannot obtain those objects)
class Rect {
  base = 3;
  height = 2;
}
const items: unknown[] = [{ base: 1 }, new Rect(), new Uint8Array(2), new DataView(new ArrayBuffer(4)), { other: 0 }];
let sum = 0;
let missing = 0;
for (const x of items) {
  const o = x as { base?: number };
  if (o.base !== undefined) sum += o.base;
  else missing++;
}
const bytes = new Uint8Array(new ArrayBuffer(8), 2, 4);
bytes[3] = 77;
console.log(sum, missing, bytes[3], bytes.byteOffset, new DataView(bytes.buffer).getUint8(5));
