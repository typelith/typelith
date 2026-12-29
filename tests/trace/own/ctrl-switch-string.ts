// switch on strings.
function op(sym: string, a: number, b: number): number {
  switch (sym) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return a / b;
    default:
      return NaN;
  }
}
const syms = ["+", "-", "*", "/", "%", ""];
for (const s of syms) console.log(s, op(s, 12, 4));
function kind(word: string): string {
  switch (word.toLowerCase()) {
    case "apple":
    case "banana":
      return "fruit";
    case "carrot":
      return "vegetable";
  }
  return "unknown";
}
console.log(kind("Apple"), kind("BANANA"), kind("carrot"), kind("rock"));
