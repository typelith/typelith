// Short-circuit evaluation of && || and the conditional operator.
let calls = 0;
function t(label: string): boolean {
  calls++;
  console.log("t", label);
  return true;
}
function f(label: string): boolean {
  calls++;
  console.log("f", label);
  return false;
}
console.log(t("a") && f("b") && t("c"));
console.log(f("d") || t("e") || f("f"));
console.log(f("g") && t("h"));
console.log(t("i") || f("j"));
console.log((t("k") ? "yes" : "no") + (f("l") ? "yes" : "no"));
console.log(calls);
const n = 5;
const label = n > 3 ? (n > 4 ? "big" : "medium") : "small";
console.log(label);
const yes: boolean = n > 0;
const no: boolean = n < 0;
console.log(!yes, !no, !!yes, yes !== no, yes === !no);
