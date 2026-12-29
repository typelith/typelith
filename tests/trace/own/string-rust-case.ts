// Exact Unicode mapping, including all Unicode 17 Case_Ignorable additions and lone surrogates.
function show(s: string): void {
  console.log(JSON.stringify(s.toLowerCase()), JSON.stringify(s.toUpperCase()));
}
for (const s of ["", "abc", "ABC", "aBc123", "AΣ", "AΣA", "AΣ\u0301", "AΣ\u0301A", "ßİﬃ", "𐐀𐐨", "\ud800A\udc00", "A\ud800Σ", "AΣ\udc00A", "\0a"]) show(s);
const ranges = [0x1acf, 0x1add, 0x1ae0, 0x1aeb, 0xa7f1, 0xa7f1, 0x10ec5, 0x10ec5, 0x10efa, 0x10efb, 0x11b60, 0x11b60, 0x11b62, 0x11b64, 0x11b66, 0x11b66, 0x11dd9, 0x11dd9, 0x16ff2, 0x16ff3, 0x1e6e3, 0x1e6e3, 0x1e6e6, 0x1e6e6, 0x1e6ee, 0x1e6ef, 0x1e6f5, 0x1e6f5, 0x1e6ff, 0x1e6ff];
for (let i = 0; i < ranges.length; i += 2) {
  for (let cp = ranges[i]!; cp <= ranges[i + 1]!; cp++) {
    const mark = String.fromCodePoint(cp);
    show("A" + mark + "Σ");
    show("AΣ" + mark + "A");
    show("AΣ" + mark);
    show(mark + "Σ");
  }
}
const saved = "ßİﬃ".toUpperCase();
console.log((1.25).toFixed(2), new RegExp("a").test("a"), saved, "AΣ".toLowerCase());
console.log("ßΣa".repeat(1000).toUpperCase().length, "ßΣa".repeat(1000).toLowerCase().length);
