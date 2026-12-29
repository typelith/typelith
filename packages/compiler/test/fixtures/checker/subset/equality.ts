export function compare(n: number, s: string, b: boolean, i: bigint, o: object,
                        u: unknown, mixed: number | string, literal: "a" | "b",
                        shape: {length: number}, other: {id: number}) {
  console.log(n == 1, s != "", b == false, i != 0n, literal == s);
  console.log(o == other, other != other, u == null, (null) != mixed);
  // @expect TSS1007
  console.log(n == s);
  // @expect TSS1007
  console.log(o != n);
  // @expect TSS1007
  console.log(u == u);
  // @expect TSS1007
  console.log(mixed != mixed);
  // @expect TSS1007
  console.log(shape == shape);
  // @expect TSS1007
  console.log(i == n);
  // @expect TSS1007
  console.log(s != b);
}
// @expect TSS1001
declare const dynamic: any;
// @expect TSS1007
console.log(dynamic == 1);
