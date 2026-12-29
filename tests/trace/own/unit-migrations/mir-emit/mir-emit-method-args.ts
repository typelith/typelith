interface Acc { add(a: number, b: number): number; }
class P implements Acc { add(a: number, b: number): number { return a + b; } }
class Q implements Acc { add(a: number, b: number): number { return a * b; } }
function run(xs: Acc[]): number {
  let s = 1;
  for (let i = 0; i < xs.length; i++) {
    s = xs[i]!.add(s, i + 1) + s;
  }
  return s;
}
console.log(run([new P(), new Q(), new P()]));
export {};
