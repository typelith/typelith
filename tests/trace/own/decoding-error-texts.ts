// What atob and a fatal TextDecoder for UTF-8 say about input they refuse. The other encodings are in textdecoder-fatal.ts.
function said(fn: () => unknown): string {
  try { return "ok " + JSON.stringify(fn()); } catch (e) { return (e as Error).name + ": " + (e as Error).message; }
}
for (const text of ["*", "a", "a=", "a==", "a===", "=", "====", "ab=", "ab=c", "ab==", "ab = =", "ab===", "abc=", "abc==", "abcd=", "abcde", "abcde=", " a b c d e\n", "abcd*", "abcd*f",
  "a\v", "a\0", "\u00e9", "\u0100bcd", "a-_b", "abcdefghi", "ab==c", "=a", ""]) {
  console.log(JSON.stringify(text), said(() => atob(text)));
}
for (const label of ["utf-8", "UTF8", "unicode-1-1-utf-8"]) {
  for (const bytes of [[0xff], [0x61, 0x80], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0xe2, 0x82, 0xac]]) {
    console.log(label, bytes.join(), said(() => new TextDecoder(label, { fatal: true }).decode(new Uint8Array(bytes))));
  }
}
const stream = new TextDecoder("utf-8", { fatal: true });
console.log("part", said(() => stream.decode(new Uint8Array([0xe2]), { stream: true })), "end", said(() => stream.decode()));
