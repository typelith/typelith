// toUpperCase / toLowerCase / trim variants.
console.log("Hello World".toUpperCase(), "Hello World".toLowerCase());
console.log("abc123XYZ".toUpperCase(), "ÀÉÎ ñ".toLowerCase(), "àéîõü".toUpperCase());
console.log("[" + "  pad  ".trim() + "]", "[" + "  pad  ".trimStart() + "]", "[" + "  pad  ".trimEnd() + "]");
console.log("[" + "\t\n x \r\n".trim() + "]", "[" + "".trim() + "]", "[" + "   ".trim() + "]");
function capitalize(w: string): string {
  return w.length === 0 ? w : w[0]!.toUpperCase() + w.slice(1).toLowerCase();
}
console.log(["hELLO", "wORLD", "", "x"].map(capitalize).join(" "));
