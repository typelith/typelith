// An uninitialized let inside a loop body starts out undefined on every iteration.
for (let i = 0; i < 3; i++) {
  let x;
  let y: number | undefined;
  console.log(x, y);
  x = i;
  y = i * 2;
  console.log(x, y);
}
let k = 0;
while (k < 2) {
  let z;
  if (k === 0) z = "first";
  console.log(z);
  k++;
}
