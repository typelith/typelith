// Uint8Array base64 / hex (ES2026: fromBase64, toBase64, setFromBase64, fromHex, toHex, setFromHex) with the TC39 options
// (alphabet, lastChunkHandling, omitPadding) and the error behaviour; errors print their type only.

function show(bytes: Uint8Array): string {
  return bytes.length + ":[" + Array.from(bytes).join(",") + "]" + (bytes.buffer.byteLength === bytes.length ? "" : " buffer=" + bytes.buffer.byteLength);
}
function attempt(label: string, f: () => string): void {
  try {
    console.log(label, f());
  } catch (e) {
    console.log(label, "throws", (e as Error).name, e instanceof SyntaxError, e instanceof TypeError);
  }
}

// ---- toBase64 ----
const enc = new TextEncoder();
for (const s of ["", "f", "fo", "foo", "foob", "fooba", "foobar"]) {
  const b = enc.encode(s);
  console.log(JSON.stringify(s), b.toBase64(), b.toBase64({ omitPadding: true }), b.toBase64({ alphabet: "base64url" }));
}
const high = new Uint8Array([0xfb, 0xff, 0xbf, 0xfe, 0x3e, 0x3f]);
console.log(high.toBase64(), high.toBase64({ alphabet: "base64url" }), high.toBase64({ alphabet: "base64url", omitPadding: true }));
console.log(new Uint8Array([255]).toBase64({ alphabet: "base64url", omitPadding: false }), new Uint8Array([255, 1]).toBase64({ omitPadding: true }));
// a subarray encodes only its window
const window = new Uint8Array([1, 2, 3, 4, 5, 6, 7]).subarray(2, 5);
console.log(window.toBase64(), window.toHex());
const all = new Uint8Array(256);
for (let i = 0; i < 256; i++) all[i] = i;
const allB64 = all.toBase64();
console.log(allB64.length, allB64.slice(0, 40), allB64.slice(-12));
console.log(all.toHex().length, all.toHex().slice(0, 32), all.toHex().slice(-16));
// options of the wrong type, through an erased signature (as an untyped caller would pass them)
const toBase64Any = new Uint8Array(1).toBase64 as unknown as (this: unknown, o?: unknown) => string;
attempt("toBase64 alphabet bad", () => toBase64Any.call(new Uint8Array(2), { alphabet: "base32" }));
attempt("toBase64 options null", () => toBase64Any.call(new Uint8Array(2), null));
attempt("toBase64 options number", () => toBase64Any.call(new Uint8Array(2), 1));
// truthiness, not the type, decides omitPadding
console.log(toBase64Any.call(new Uint8Array([1]), { omitPadding: 1 }), toBase64Any.call(new Uint8Array([1]), { omitPadding: "" }));
console.log(new Uint8Array([1]).toBase64({}), new Uint8Array([1]).toBase64(undefined));

// ---- fromBase64 ----
const decodes: string[] = [
  "", "Zg==", "Zm8=", "Zm9v", "Zm9vYg==", "Zm9vYmE=", "Zm9vYmFy", "Zg", "Zm8", "Zm9vYg",
  " Zm 9v\tYm\nFy\r\f ", "Zm9vYg = =", "Zm9vYmE =", "Zm9v Y g = =  ",
  "Z", "Zm9vY", "Z===", "Zg===", "Zm9=v", "Zg=a", "Zm8==", "Zg=", "=", "====", "Zm9v====",
  "Zm9v*", "Zm9v-_", "+/+/", "-_-_", "Zh==", "Zm9=", "Zm9vYh==", "Zm9vYmF=",
];
for (const s of decodes) {
  for (const last of ["loose", "strict", "stop-before-partial"] as const) {
    attempt(JSON.stringify(s) + " " + last, () => show(Uint8Array.fromBase64(s, { lastChunkHandling: last })));
  }
}
for (const s of ["-_-_", "+/+/", "_w", "_w==", "/w=="]) {
  attempt(JSON.stringify(s) + " url", () => show(Uint8Array.fromBase64(s, { alphabet: "base64url" })));
  attempt(JSON.stringify(s) + " std", () => show(Uint8Array.fromBase64(s, { alphabet: "base64" })));
}
attempt("default options", () => show(Uint8Array.fromBase64("Zg")));
attempt("empty options", () => show(Uint8Array.fromBase64("Zg", {})));
attempt("non-ASCII", () => show(Uint8Array.fromBase64("Zm9vé")));
attempt("NBSP is not whitespace", () => show(Uint8Array.fromBase64("Zm9v ")));
attempt("round trip", () => String(Uint8Array.fromBase64(allB64).every((v, i) => v === i)));

// options and argument types (through erased signatures, as an untyped caller would pass them)
const fromBase64Raw = Uint8Array.fromBase64 as unknown as (s: unknown, o?: unknown) => Uint8Array;
const fromHexRaw = Uint8Array.fromHex as unknown as (s: unknown) => Uint8Array;
attempt("fromBase64 number", () => show(fromBase64Raw(42)));
attempt("fromBase64 options null", () => show(fromBase64Raw("Zg==", null)));
attempt("fromBase64 options string", () => show(fromBase64Raw("Zg==", "base64")));
attempt("fromBase64 alphabet bad", () => show(fromBase64Raw("Zg==", { alphabet: "BASE64" })));
attempt("fromBase64 alphabet number", () => show(fromBase64Raw("Zg==", { alphabet: 64 })));
attempt("fromBase64 lastChunkHandling bad", () => show(fromBase64Raw("Zg==", { lastChunkHandling: "lax" })));
// an invalid option is reported before the input is decoded
attempt("bad option and bad input", () => show(fromBase64Raw("*", { lastChunkHandling: "lax" })));
attempt("fromHex number", () => show(fromHexRaw(10)));
// An invalid option value is never coerced (no toString call, no user exception), the error is a plain TypeError
let coerced = 0;
const evil = { toString(): string { coerced++; throw new RangeError("leaked"); } };
attempt("alphabet object toString", () => show(fromBase64Raw("Zg==", { alphabet: evil })));
attempt("lastChunkHandling object toString", () => show(fromBase64Raw("Zg==", { lastChunkHandling: evil })));
attempt("toBase64 alphabet object toString", () => toBase64Any.call(new Uint8Array(2), { alphabet: evil }));
attempt("setFromBase64 alphabet object toString", () => String(new Uint8Array(4).setFromBase64("Zg==", { alphabet: evil as unknown as "base64" }).read));
console.log("coerced", coerced);

// ---- fromHex ----
for (const s of ["", "00", "0aFf", "deadBEEF", "0", "abc", "zz", "0g", " 00", "00 ", "-1", "٠٠"]) {
  attempt("hex " + JSON.stringify(s), () => show(Uint8Array.fromHex(s)));
}

// ---- setFromBase64 / setFromHex ----
function into(n: number, f: (target: Uint8Array) => { read: number; written: number }): string {
  const target = new Uint8Array(n).fill(0xee);
  try {
    const r = f(target);
    return "read=" + r.read + " written=" + r.written + " " + show(target);
  } catch (e) {
    return "throws " + (e as Error).name + " " + show(target);
  }
}
const sets: [number, string][] = [
  [8, "Zm9vYmFy"], [6, "Zm9vYmFy"], [5, "Zm9vYmFy"], [4, "Zm9vYmFy"], [3, "Zm9vYmFy"], [2, "Zm9vYmFy"], [0, "Zm9vYmFy"],
  [1, "Zg=="], [1, "Zm8="], [2, "Zm8="], [1, "Zm9v"], [4, "Zm9vYg"], [4, "Zm9vYm"], [5, "Zm9vYmE"],
  [8, "Zm9v Zm9v"], [3, "Zm9v Zm9v"], [1, "Zg== "],
  [4, "YWFhYW="], [4, "YWFhYQ==!"], [3, "YWFhYQ=="], [1, "Zg==  x"], [0, "  "], [0, "*"], [0, "="], [8, "Zm9vYmFy*"], [8, "Zm9v*mFy"], [8, "Zm9vY"], [8, "  "], [2, " Zm9v"],
];
for (const [n, s] of sets) {
  for (const last of ["loose", "strict", "stop-before-partial"] as const) {
    console.log("set", n, JSON.stringify(s), last, into(n, (t) => t.setFromBase64(s, { lastChunkHandling: last })));
  }
}
console.log("set url", into(3, (t) => t.setFromBase64("-_-_", { alphabet: "base64url" })));
console.log("set url std", into(3, (t) => t.setFromBase64("-_-_")));
console.log("set window", (() => {
  const base = new Uint8Array(6);
  const r = base.subarray(2, 4).setFromBase64("/w//");
  return r.read + " " + r.written + " " + show(base);
})());
for (const [n, s] of [[4, "deadbeef"], [2, "deadbeef"], [3, "deadbeef"], [8, "dead"], [4, "deadbXef"], [4, "dea"], [0, "ab"], [0, "a"], [2, "0000 "], [2, "000000"], [4, ""]] as [number, string][]) {
  console.log("sethex", n, JSON.stringify(s), into(n, (t) => t.setFromHex(s)));
}
const setFromBase64Raw = new Uint8Array(4).setFromBase64 as unknown as (this: unknown, s: unknown, o?: unknown) => { read: number; written: number };
const setFromHexRaw = new Uint8Array(4).setFromHex as unknown as (this: unknown, s: unknown) => { read: number; written: number };
attempt("setFromBase64 number", () => String(setFromBase64Raw.call(new Uint8Array(4), 5).read));
attempt("setFromBase64 options bad", () => String(setFromBase64Raw.call(new Uint8Array(4), "Zg==", { alphabet: "url" }).read));
attempt("setFromBase64 options null", () => String(setFromBase64Raw.call(new Uint8Array(4), "Zg==", null).read));
attempt("setFromHex number", () => String(setFromHexRaw.call(new Uint8Array(4), 5).read));

// ---- receivers ----
const toHexRaw = new Uint8Array(1).toHex as unknown as (this: unknown) => string;
const toBase64Raw = new Uint8Array(1).toBase64 as unknown as (this: unknown, o?: unknown) => string;
attempt("toHex on Uint8Array", () => toHexRaw.call(new Uint8Array([171])));
attempt("toHex on Int8Array", () => toHexRaw.call(new Int8Array(1)));
attempt("toHex on Uint8ClampedArray", () => toHexRaw.call(new Uint8ClampedArray(1)));
attempt("toBase64 on array", () => toBase64Raw.call([1, 2]));
attempt("toBase64 on ArrayBuffer", () => toBase64Raw.call(new ArrayBuffer(2)));
attempt("setFromHex on Uint16Array", () => String(setFromHexRaw.call(new Uint16Array(2), "00").read));
// the receiver is checked before the string argument
attempt("setFromBase64 on DataView with number", () => String(setFromBase64Raw.call(new DataView(new ArrayBuffer(2)), 5).read));

// ---- a detached buffer (a BYOB read transfers the view's buffer) ----
async function detached(): Promise<void> {
  const stream = new ReadableStream({
    type: "bytes",
    pull(c: ReadableByteStreamController): void { c.enqueue(new Uint8Array([1])); },
  });
  const reader = stream.getReader({ mode: "byob" });
  const view = new Uint8Array(4);
  await reader.read(view);
  console.log("detached length", view.length, view.byteLength);
  attempt("detached toHex", () => view.toHex());
  attempt("detached toBase64", () => view.toBase64());
  attempt("detached toBase64 bad option", () => toBase64Raw.call(view, { alphabet: 1 }));
  attempt("detached setFromHex", () => String(view.setFromHex("00").written));
  attempt("detached setFromBase64", () => String(view.setFromBase64("AA==").written));
  attempt("detached setFromHex bad arg", () => String(setFromHexRaw.call(view, 1).written));
}
detached();
