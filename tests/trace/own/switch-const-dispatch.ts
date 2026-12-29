const Zero = 0, Two = 2;
function numbers(n: number): string {
  let s = "";
  switch (n) {
    case Zero: s += "zero";
    default: s += "default";
    case Two: s += "two"; break;
    case 0: s += "duplicate";
  }
  return s;
}
const Astral = "😀", Private = "\ue000";
function strings(s: string): number {
  switch (s) {
    case Private: return 1;
    default: return 2;
    case Astral: return 3;
    case "": return 4;
    case "😀": return 5;
  }
}
console.log(numbers(-0), numbers(NaN), numbers(2), numbers(0.5));
console.log(strings(""), strings("😀"), strings("\ue000"), strings("other"));
