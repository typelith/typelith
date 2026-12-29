// JSON.parse syntax errors: SyntaxError with Node's messages (position, line and column).
const bad = [
  "", " ", "x", "{", "[", "[1,", "[1,]", '{"a":1,}', '{"a"}', '{"a" 1}', "{a:1}", "tru", "true x", "nul",
  '"abc', '"a\\x"', '"a\nb"', "01", "-", "1.", "1e", "1e+", "+1", ".5", "[1 2]", '{"a":1 "b":2}', '"\\u12G4"',
  '{"a":}', "123abc", "undefined", "NaN", "Infinity", "[object Object]", '"\\u12', "t1", 'tr"', "[1,2\n,3\n x]",
  "\r\n\r\nx", '{"a":1,"b":2,"c":3,"d":[1,2,3,x]}', "0x", "-0x", "1.e5", "[01]", '"\\', "{} {}", "[1]]",
  '["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", tru]', "x234567890123456789012", "[-]", "-01",
  '{"a":1,"b" 2}', "é", "fals", "nulll", '"\t"', '"\u0000"', "[1,2,3,4,5,6,7,8,9,10,11,12] x",
];
for (const t of bad) {
  try {
    JSON.parse(t);
    console.log("parsed?", JSON.stringify(t));
  } catch (e) {
    if (e instanceof SyntaxError) console.log(e.name + ": " + e.message);
    else console.log("other error");
  }
}
