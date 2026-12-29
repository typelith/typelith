const view = new DataView(new ArrayBuffer(260));
let sum = 0;
for (let i = 0; i < 500000; i++) {
  const at = i & 255;
  view.setUint32(at, i, false);
  sum += view.getUint32(at, true);
}
console.log(sum);
