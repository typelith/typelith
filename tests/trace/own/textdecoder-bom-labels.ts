// TextDecoder legacy encodings: labels and canonical names, BOM handling (ignoreBOM), streaming across chunks, errors.
function show(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) out += (i ? " " : "") + s.charCodeAt(i).toString(16);
  return out;
}
for (const l of ["gbk", "GB2312", " Big5 ", "utf-16", "utf-16le", "ucs-2", "utf-16be", "latin1", "ascii", "iso-8859-2", "iso-8859-8-i",
  "koi8-r", "koi8-u", "macintosh", "x-mac-cyrillic", "ibm866", "euc-jp", "iso-2022-jp", "shift_jis", "sjis", "euc-kr", "gb18030",
  "windows-1250", "windows-874", "x-user-defined", "utf8", "unicode-1-1-utf-8"]) {
  console.log(JSON.stringify(l), new TextDecoder(l).encoding);
}
for (const l of ["bogus", "utf-7", "replacement", "hz-gb-2312", "iso-2022-kr", ""]) {
  try { new TextDecoder(l); console.log(JSON.stringify(l), "ok"); } catch (e) { console.log(JSON.stringify(l), (e as Error).name, (e as Error).message); }
}
const le = [0xff, 0xfe, 0x41, 0x00, 0x42, 0x00];
const be = [0xfe, 0xff, 0x00, 0x41, 0x00, 0x42];
console.log("le bom", show(new TextDecoder("utf-16le").decode(new Uint8Array(le))));
console.log("le keep", show(new TextDecoder("utf-16le", { ignoreBOM: true }).decode(new Uint8Array(le))));
console.log("be bom", show(new TextDecoder("utf-16be").decode(new Uint8Array(be))));
console.log("be keep", show(new TextDecoder("utf-16be", { ignoreBOM: true }).decode(new Uint8Array(be))));
// a BOM of another encoding is not this encoding's BOM
console.log("le sees be bom", show(new TextDecoder("utf-16le").decode(new Uint8Array(be))));
console.log("gbk utf8 bom", show(new TextDecoder("gbk").decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]))));
// the BOM is stripped once per stream, then again after the stream ends
const s = new TextDecoder("utf-16le");
console.log("s1", show(s.decode(new Uint8Array([0xff, 0xfe, 0x41]), { stream: true })));
console.log("s2", show(s.decode(new Uint8Array([0x00, 0xff, 0xfe, 0x42, 0x00]))));
console.log("s3", show(s.decode(new Uint8Array([0xff, 0xfe, 0x43, 0x00]))));
// multi-byte sequences split across chunks
const g = new TextDecoder("gbk");
const parts: string[] = [];
for (const b of [0xc4, 0xe3, 0xba, 0xc3]) parts.push(JSON.stringify(g.decode(new Uint8Array([b]), { stream: true })));
parts.push(JSON.stringify(g.decode()));
console.log(parts.join(" "));
console.log("trailing", show(new TextDecoder("gbk").decode(new Uint8Array([0x41, 0xc4]))));
console.log("surrogate", show(new TextDecoder("utf-16le").decode(new Uint8Array([0x3d, 0xd8, 0x00, 0xde]))));
console.log("lone", show(new TextDecoder("utf-16le").decode(new Uint8Array([0x3d, 0xd8, 0x41, 0x00]))));
// views: offset and length of a typed array, ArrayBuffer, DataView
const buf = new Uint8Array([0, 0, 0xc4, 0xe3, 0xba, 0xc3, 0]).buffer;
console.log(new TextDecoder("gbk").decode(new Uint8Array(buf, 2, 4)), new TextDecoder("gbk").decode(buf.slice(2, 6)), new TextDecoder("gbk").decode(new DataView(buf, 2, 4)));
console.log("empty", JSON.stringify(new TextDecoder("big5").decode(new Uint8Array(0))), JSON.stringify(new TextDecoder("big5").decode()));
console.log("x-user-defined", show(new TextDecoder("x-user-defined").decode(new Uint8Array([0x41, 0x80, 0xff]))));
console.log("1252", show(new TextDecoder("windows-1252").decode(new Uint8Array([0x80, 0x8d, 0x9f, 0xe9]))));
console.log("koi8-r", new TextDecoder("koi8-r").decode(new Uint8Array([0xf0, 0xd2, 0xc9, 0xd7, 0xc5, 0xd4])));
console.log("iso-2022-jp", new TextDecoder("iso-2022-jp").decode(new Uint8Array([0x1b, 0x24, 0x42, 0x24, 0x33, 0x24, 0x73, 0x1b, 0x28, 0x42, 0x41])));
console.log("euc-kr", new TextDecoder("euc-kr").decode(new Uint8Array([0xbe, 0xc8, 0xb3, 0xe7])));
console.log("gb18030 4-byte", show(new TextDecoder("gb18030").decode(new Uint8Array([0x81, 0x30, 0x81, 0x30, 0x95, 0x32, 0x82, 0x36]))));
try { new TextDecoder("gbk").decode(123 as unknown as Uint8Array); } catch (e) { console.log("bad input", (e as Error).name); }
