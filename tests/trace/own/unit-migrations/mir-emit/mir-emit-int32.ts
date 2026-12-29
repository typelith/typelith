function negz(k: number): string {
  let z = 0;
  for (let i = 0; i < 3; i++) z = i * k;      // 2 * -1 = -2; but 0 * -1 = -0 on the first round
  let m = 0;
  for (let i = 0; i < 2; i++) m = (i - 1) % 1; // -1 % 1 = -0
  let n = 0;
  for (let i = 0; i < 1; i++) n = -i;          // -0
  return [1 / (0 * k), 1 / m, 1 / n, z].join(',');
}
function big(): number[] {
  let s = 0;
  for (let i = 0; i < 70000; i++) s += i;      // exceeds int32 on the way: stays exact as f64
  let b = 0;
  for (let i = 0; i < 3; i++) b = (1 << 30) + i; // above i31: boxing goes through f64
  const arr: unknown[] = [b, b - 5];
  let x = 7;
  for (let i = 0; i < 4; i++) x = (x * 3) & 1023;
  return [s, b, arr[0] as number, arr[1] as number, x];
}
function misc(): string {
  let c = 0;
  for (let i = 0; i < 5; i++) c = c + 2;
  const t = typeof c;
  const truthy = c ? 'y' : 'n';
  let zero = 0;
  for (let i = 0; i < 2; i++) zero = i - i;
  return t + truthy + (zero ? 'y' : 'n') + String(c) + ':' + (c / 4);
}
console.log(negz(-1), big().join(' '), misc());
export {};
