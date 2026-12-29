const a = new Uint8Array(4);
a[0] = 257;
a[1] = 2;
a[2] = a[0]! + a[1]!;
a[3] = a[2]! * 2;
let sum = 0;
for (let i = 0; i < 4; i++) {
  sum += a[i]!;
}
console.log(sum);
