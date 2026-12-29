// JSON strings whose quote, backslash or control character falls around the scanner's boundaries (the first
// 16 units are tested inline, then the runtime's word / block scan of 8 bytes, 4 UTF-16 units and 32-unit blocks):
// clean strings, every escape, a raw control character and an unterminated string at each position, in ASCII and
// UTF-16 texts (a non-ASCII character elsewhere in the text), through the generic parse, the typed reader and a
// member the typed reader skips.
const positions = [0, 1, 7, 8, 9, 15, 16, 17, 23, 31, 32, 33, 40, 47, 63, 64, 65, 100];
const escapes = ["\\n", "\\\"", "\\\\", "\\/", "\\u00e9", "\\ud83d\\ude00", "\\t"];

function filler(n: number, wide: boolean): string {
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(97 + (i % 26));
  return wide ? s + "é" : s;
}

function show(f: () => unknown): string {
  try {
    return JSON.stringify(f());
  } catch (e) {
    return e instanceof Error ? e.name + ": " + e.message : "?";
  }
}

let lines = 0;
let digest = 0;
function out(line: string): void {
  // every line is printed; the digest is a cheap cross-check of the whole run
  lines++;
  for (let i = 0; i < line.length; i++) digest = (Math.imul(digest, 31) + line.charCodeAt(i)) | 0;
  console.log(line);
}

for (const wide of [false, true]) {
  for (const at of positions) {
    const head = filler(at, false);
    const tail = filler(5 + (at % 7), wide);
    // clean
    const clean = '"' + head + tail + '"';
    out("clean " + at + " " + show(() => JSON.parse(clean)));
    for (const e of escapes) {
      const text = '"' + head + e + tail + e + '"';
      out("escape " + at + " " + show(() => JSON.parse(text)));
      out("typed " + at + " " + show(() => JSON.parse<{ a: string }>('{"a":' + text + "}").a));
      out("skipped " + at + " " + show(() => JSON.parse<{ b: number }>('{"x":' + text + ',"b":1}').b));
    }
    // a raw control character, before and after an escape
    out("control " + at + " " + show(() => JSON.parse('"' + head + "\u0001" + tail + '"')));
    out("control2 " + at + " " + show(() => JSON.parse('"' + head + "\\n" + tail + "\n" + '"')));
    out("typedcontrol " + at + " " + show(() => JSON.parse<{ a: string }>('{"a":"' + head + "\t" + tail + '"}').a));
    out("skippedcontrol " + at + " " + show(() => JSON.parse<{ b: number }>('{"x":"' + head + "\u001f" + '","b":1}').b));
    // unterminated, also right after an escape
    out("open " + at + " " + show(() => JSON.parse('"' + head + tail)));
    out("open2 " + at + " " + show(() => JSON.parse('"' + head + "\\u0041" + tail)));
    out("openbs " + at + " " + show(() => JSON.parse('"' + head + "\\")));
    out("badescape " + at + " " + show(() => JSON.parse('"' + head + "\\x" + tail + '"')));
  }
}
console.log("lines", lines, "digest", digest);
