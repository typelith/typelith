// switch with fallthrough, default in the middle, and breaks.
function name(n: number): string {
  let r = "";
  switch (n) {
    case 0:
      r += "zero";
      break;
    case 1:
    case 2:
      r += "one-or-two";
      break;
    case 3:
      r += "three,";
    // falls through
    case 4:
      r += "four";
      break;
    default:
      r += "other,";
    // falls through
    case 5:
      r += "five";
  }
  return r;
}
for (let i = -1; i <= 7; i++) console.log(i, name(i));
function noDefault(n: number): number {
  switch (n) {
    case 10:
      return 100;
    case 20:
      return 200;
  }
  return -1;
}
console.log(noDefault(10), noDefault(20), noDefault(30));
let x = 2;
switch (x * 2) {
  case 1 + 1:
    console.log("two");
    break;
  case 2 + 2:
    console.log("four");
    break;
}
