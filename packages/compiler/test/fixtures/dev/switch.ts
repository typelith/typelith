// switch: integer constant cases use native SWITCH (NaN, 1.5, -0, discriminants beyond i32 take the right branch), string and non-constant cases use a comparison chain, fallthrough and labeled break
function num(n: number): string {
  switch (n) {
    case 0:
      return "zero";
    case 1:
    case 2:
      return "small";
    case -5:
      return "minus five";
    case 2147483647:
      return "max";
    default:
      return "other";
  }
}
function fall(n: number): number {
  let acc = 0;
  switch (n) {
    case 1:
      acc += 1;
    case 2:
      acc += 10;
      break;
    case 3:
      acc += 100;
    default:
      acc += 1000;
  }
  return acc;
}
function word(s: string): number {
  switch (s) {
    case "a":
      return 1;
    case "bb":
      return 2;
    default:
      return 0;
  }
}
let calls = 0;
function key(k: number): number {
  calls++;
  return k;
}
function dynamic(n: number): string {
  switch (n) {
    case key(1):
      return "one";
    case key(2):
      return "two";
  }
  return "none";
}
console.log(num(0), num(-0), num(1), num(2), num(1.5), num(NaN), num(-5), num(2147483647), num(4294967296), num(3));
console.log(fall(1), fall(2), fall(3), fall(4));
console.log(word("a"), word("bb"), word("c"), word(""));
console.log(dynamic(2), dynamic(7), calls);
outer: for (let i = 0; i < 3; i++) {
  switch (i) {
    case 1:
      continue outer;
    case 2:
      break outer;
  }
  console.log("i", i);
}
