// BigInt around the edges of the unboxed range: values near ±2^63 and ±2^64 through
// every operator, so each result is checked on both the inline fast path and the slow path / promotion to the heap.
const P63 = 9223372036854775808n;
const P64 = 18446744073709551616n;

function edges(): bigint[] {
  const out: bigint[] = [];
  const bases: bigint[] = [0n, P63, P64, P64 * P64];
  for (const b of bases) {
    for (const d of [-2n, -1n, 0n, 1n, 2n]) {
      out.push(b + d);
      out.push(-(b + d));
    }
  }
  out.push(3n, -3n, 7n, -7n, 4294967296n, -4294967296n);
  return out;
}

function main(): void {
  const vs = edges();
  let lines = 0;
  for (const a of vs) {
    for (const b of vs) {
      const parts: string[] = [a.toString(), b.toString(), (a + b).toString(), (a - b).toString(), (a * b).toString()];
      if (b !== 0n) {
        parts.push((a / b).toString(), (a % b).toString());
      }
      parts.push(String(a < b), String(a <= b), String(a > b), String(a >= b), String(a === b), String(a !== b));
      parts.push((a & b).toString(), (a | b).toString(), (a ^ b).toString());
      console.log(parts.join(" "));
      lines++;
    }
    console.log("neg", (-a).toString(), "not", (~a).toString(), "inc", (a + 1n).toString(), "dec", (a - 1n).toString());
    console.log("asIntN64", BigInt.asIntN(64, a).toString(), "asUintN64", BigInt.asUintN(64, a).toString(),
      "asIntN65", BigInt.asIntN(65, a).toString(), "asUintN1", BigInt.asUintN(1, a).toString());
    console.log("shifts", (a << 1n).toString(), (a >> 1n).toString(), (a << 63n).toString(), (a >> 63n).toString(),
      (a << 64n).toString(), (a >> 64n).toString(), (a << -2n).toString());
    console.log("hex", a.toString(16), "number", Number(a), "cmp", a < 9223372036854775807.5, a > -1e19, a <= 1.8446744073709552e19);
  }
  // overflow promotion: an unboxed loop that leaves the range and comes back
  let x = 1n;
  const trail: string[] = [];
  for (let i = 0; i < 70; i++) {
    x *= 2n;
    if (i % 10 === 9) trail.push(x.toString());
  }
  for (let i = 0; i < 70; i++) x /= 2n;
  trail.push(x.toString());
  console.log(trail.join(","));
  // i64 extremes on the i64 division fast path
  const minI64 = -P63;
  console.log((minI64 / -1n).toString(), (minI64 % -1n).toString(), (minI64 / 1n).toString(), ((P63 - 1n) / -1n).toString());
  console.log((P64 - 1n) * (P64 - 1n), (P64 - 1n) / (P63 - 1n), (-P64) / 2n, (-P64 - 1n) / 2n, (-P64) % 3n);
  console.log(lines);
}
main();
