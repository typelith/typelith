function stable(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) n++;
  return n;
}
function reassigned(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    n++;
    if (i === 0) s = "x";
  }
  return n;
}
function arrayLength(a: number[]): number {
  let n = 0;
  for (let i = 0; i < a.length; i++) n++;
  return n;
}
console.log(stable(""), stable("abcd"), stable("你好😀"));
console.log(reassigned("abcd"), reassigned("你好😀"), arrayLength([1, 2, 3]));
export {};
