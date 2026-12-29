// V8JS/Wasm differential: bit patterns, unequal margins, notation thresholds,
// subnormals and fallback interleaved with the bounded decimal digit loop.
const storage = new ArrayBuffer(8);
const view = new DataView(storage);
function show(hi: number, lo: number): void {
  view.setUint32(0, hi);
  view.setUint32(4, lo);
  const x = view.getFloat64(0);
  console.log(String(x), String(-x), JSON.stringify([x, -x]));
}
const special: number[] = [0, -0, 0 / 0, 1 / 0, -1 / 0, 5e-324,
  2.2250738585072014e-308, 1.7976931348623157e308,
  0.1, 0.25, 1.25, 1 / 3, 1e-7, 1e-6, 1e20, 1e21, 9007199254740992];
for (let i = 0; i < special.length; i++) {
  const x = special[i]!;
  console.log(String(x), String(-x), JSON.stringify([x, -x]));
}
let state = 0x37519;
function randomWord(): number {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return state >>> 0;
}
for (let i = 0; i < 256; i++) {
  const hi = randomWord();
  const lo = randomWord();
  show(hi, lo);
  if ((i & 15) === 0) {
    show(hi, (lo - 1) >>> 0);
    show(hi, (lo + 1) >>> 0);
  }
}
for (let i = 0; i < 128; i++) {
  const x = (randomWord() & 0xfffffff) / 268435456;
  console.log(String(x), String(-x), JSON.stringify([x, -x]));
}
