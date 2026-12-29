// A structural / interface receiver that is an array at runtime: constant numeric index write and read-back,
// including the in-place widening of a number[] when a string is stored.
interface Slots {
  0?: number | string;
  2?: number | string;
  length: number;
}
function put0(s: Slots, v: number | string): void {
  s[0] = v;
}
function put2(s: Slots, v: number | string): void {
  s[2] = v;
}
function read0(s: Slots): number | string | undefined {
  return s[0];
}
function read2(s: Slots): number | string | undefined {
  return s[2];
}
const xs: number[] = [1, 2, 3];
put0(xs, 40);
console.log(read0(xs), xs[0], xs.length);
put2(xs, 5.5);
console.log(read2(xs), xs);
put0(xs, "s");
console.log(read0(xs), xs[0], xs[1], xs);
const ys: (number | string)[] = ["a", 2, "c"];
put2(ys, "z");
put0(ys, 9);
console.log(read0(ys), read2(ys), ys);
