function compare(n: number, s: string, b: boolean, i: bigint, ref: object, other: object) {
  console.log(n == 0, n != n, s == "汉", s != "", b == true, b != false);
  console.log(i == 9007199254740993n, i != 0n, ref == other, ref != other);
}
const obj = {id: 1};
compare(-0, "汉", true, 9007199254740993n, obj, obj);
compare(NaN, "", false, 0n, obj, {id: 1});
let calls = 0;
function nextValue(): number | undefined { return ++calls === 1 ? undefined : 0; }
console.log((null) == nextValue(), nextValue() != null, calls);
