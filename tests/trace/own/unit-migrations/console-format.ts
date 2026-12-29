// Exercise format-string dispatch, missing substitutions, extra values and
// plain arguments through the same console entry point a program calls.
const formats = ["%s|%d|%i|%f", "%s %s", "100%", "%%", "a%", "%j %c %x", "%O and %s", "%d%%", "%i"];
for (const fmt of formats) {
  console.log(fmt);
  console.log(fmt, "17.9px", " 3e2", "5", "x");
  console.log(fmt, 42, false, null, undefined);
}
console.log("plain", [1, "a"], new Set([2, 3]), new Map([["k", 4]]));
console.log();
