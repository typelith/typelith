// repeat, padStart, padEnd.
console.log("ab".repeat(3), "x".repeat(0) === "", "-".repeat(10));
console.log("5".padStart(3, "0"), "abc".padStart(6), "abc".padStart(2), "abc".padStart(8, "12"));
console.log("5".padEnd(3, "0") + "|", "abc".padEnd(6) + "|", "abc".padEnd(8, "xy") + "|");
console.log("7".padStart(3, ""), "ab".padEnd(5, "") + "|");
for (let i = 1; i <= 1000; i *= 10) {
  console.log(String(i).padStart(5, " ") + " | " + String(i * i).padEnd(8, ".") + "|");
}
