// Typed ports of FileAPI/blob/*.any.js and FileAPI/file/*.any.js. Sections are headed by the upstream file.
// The form-data files post to an echo server upstream; here the same body is read with new Response(form).text().
import { assert_array_bytes, assert_bytes_equals, assert_equals, assert_greater_than, assert_not_equals, assert_strings_equals, assert_throws_exactly, assert_true, assert_false, file, promise_test, run, test } from "./harness.js";

interface Want { expected: string; type: string; desc: string }
function test_blob(fn: () => Blob, want: Want): void {
  promise_test(want.desc, async () => {
    const blob = fn();
    assert_true(blob instanceof Blob);
    assert_false(blob instanceof File);
    assert_equals(blob.type, want.type);
    assert_equals(blob.size, want.expected.length);
    assert_equals(await blob.text(), want.expected);
  });
}
function test_blob_binary(fn: () => Blob, expected: number[], desc: string): void {
  promise_test(desc, async () => {
    const blob = fn();
    assert_true(blob instanceof Blob);
    assert_false(blob instanceof File);
    assert_equals(blob.type, "");
    assert_equals(blob.size, expected.length);
    const ab = await blob.arrayBuffer();
    assert_true(ab instanceof ArrayBuffer, "Result should be an ArrayBuffer");
    assert_array_bytes(new Uint8Array(ab), expected);
  });
}
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const unusual = new Uint8Array([8, 241, 48, 123, 151]);

// @wpt FileAPI/blob/Blob-array-buffer.any.js
file("FileAPI/blob/Blob-array-buffer");
for (const sample of [{ name: "Blob.arrayBuffer()", data: utf8("PASS") }, { name: "empty Blob data", data: utf8("") }]) {
  promise_test(sample.name, async () => {
    const buffer = await new Blob([sample.data]).arrayBuffer();
    assert_true(buffer instanceof ArrayBuffer);
    assert_bytes_equals(new Uint8Array(buffer), sample.data);
  });
}
for (const sample of [{ name: "non-ascii input", data: utf8("\u08B8\u000a") }, { name: "non-unicode input", data: unusual }]) {
  promise_test(sample.name, async () => {
    assert_bytes_equals(new Uint8Array(await new Blob([sample.data]).arrayBuffer()), sample.data);
  });
}
promise_test("concurrent reads", async () => {
  const data = utf8("PASS");
  const blob = new Blob([data]);
  const results = await Promise.all([blob.arrayBuffer(), blob.arrayBuffer(), blob.arrayBuffer()]);
  for (const buffer of results) {
    assert_true(buffer instanceof ArrayBuffer);
    assert_bytes_equals(new Uint8Array(buffer), data);
  }
});

// @wpt FileAPI/blob/Blob-bytes.any.js
file("FileAPI/blob/Blob-bytes");
for (const sample of [{ name: "Blob.bytes()", data: utf8("PASS") }, { name: "empty Blob data", data: utf8("") }]) {
  promise_test(sample.name, async () => {
    const bytes = await new Blob([sample.data]).bytes();
    assert_true(bytes instanceof Uint8Array);
    assert_bytes_equals(bytes, sample.data);
  });
}
for (const sample of [{ name: "non-ascii input", data: utf8("\u08B8\u000a") }, { name: "non-unicode input", data: unusual }]) {
  promise_test(sample.name, async () => {
    assert_bytes_equals(await new Blob([sample.data]).bytes(), sample.data);
  });
}
promise_test("concurrent reads", async () => {
  const data = utf8("PASS");
  const blob = new Blob([data]);
  const results = await Promise.all([blob.bytes(), blob.bytes(), blob.bytes()]);
  for (const bytes of results) {
    assert_true(bytes instanceof Uint8Array);
    assert_bytes_equals(bytes, data);
  }
});

// @wpt FileAPI/blob/Blob-constructor-detached-buffer.any.js
// @dropped all: a buffer cannot be detached (no MessageChannel, ArrayBuffer.transfer or structuredClone transfer)

// @wpt FileAPI/blob/Blob-constructor-endings.any.js
// @dropped 7 values outside "transparent" | "native" are type errors
file("FileAPI/blob/Blob-constructor-endings");
const endingValues: ("transparent" | "native")[] = ["transparent", "native"];
for (const value of endingValues) {
  test("Valid endings value " + value, () => {
    assert_true(new Blob([], { endings: value }) instanceof Blob, "Constructor should allow endings");
  });
}
test("Exception propagation from options", () => {
  const thrown = new Error("test");
  assert_throws_exactly(thrown, () => new Blob([], { get endings(): "native" { throw thrown; } }), "Blob constructor should propagate exceptions");
});
test("The endings options property is used", () => {
  let got = false;
  new Blob([], { get endings(): "native" { got = true; return "native"; } });
  assert_true(got, "The endings property was accessed during construction.");
});

// @wpt FileAPI/blob/Blob-constructor.any.js
// @dropped 40 tests pass values the types refuse, patch prototypes, use MessagePort, or need Float16Array / BigInt64Array
file("FileAPI/blob/Blob-constructor");
test("Blob constructor with no arguments", () => {
  const blob = new Blob();
  assert_true(blob instanceof Blob);
  assert_equals(String(blob), "[object Blob]");
  assert_equals(blob.size, 0);
  assert_equals(blob.type, "");
});
test("Blob constructor without brackets", () => {
  const blob = new Blob;
  assert_true(blob instanceof Blob);
  assert_equals(blob.size, 0);
  assert_equals(blob.type, "");
});
test("Blob constructor with undefined as first argument", () => {
  const blob = new Blob(undefined);
  assert_true(blob instanceof Blob);
  assert_equals(String(blob), "[object Blob]");
  assert_equals(blob.size, 0);
  assert_equals(blob.type, "");
});
test("A plain object with custom @@iterator is a sequence", () => {
  const parts: Iterable<string> = {
    [Symbol.iterator](): Iterator<string> {
      let i = 0;
      const values = ["ab", "cde"];
      return { next: (): IteratorResult<string> => i < values.length ? { done: false, value: values[i++]! } : { done: true, value: undefined } };
    },
  };
  const blob = new Blob(parts);
  assert_equals(blob.size, 5, "Custom @@iterator should be treated as a sequence");
});
test_blob(() => new Blob([new ArrayBuffer(8)]), { expected: "\0\0\0\0\0\0\0\0", type: "", desc: "ArrayBuffer elements" });
test_blob(() => new Blob([
  new Uint8Array([0x50, 0x41, 0x53, 0x53]),
  new Int8Array([0x50, 0x41, 0x53, 0x53]),
  new Uint16Array([0x4150, 0x5353]),
  new Int16Array([0x4150, 0x5353]),
  new Uint32Array([0x53534150]),
  new Int32Array([0x53534150]),
  new Float32Array([0xD341500000]),
]), { expected: "PASSPASSPASSPASSPASSPASSPASS", type: "", desc: "typed arrays as elements" });
test_blob(() => new Blob([new Float64Array([2510297372767036725005267563121821874921913208671273727396467555337665343087229079989707079680])]), { expected: "PASSPASS", type: "", desc: "Float64Array element" });
test_blob(() => {
  const blob = new Blob(["foo"]);
  return new Blob([blob, blob]);
}, { expected: "foofoo", type: "", desc: "Array with two blobs" });
test_blob_binary(() => {
  const view = new Uint8Array([0, 255, 0]);
  return new Blob([view.buffer, view.buffer]);
}, [0, 255, 0, 0, 255, 0], "Array with two buffers");
test_blob_binary(() => {
  const view = new Uint8Array([0, 255, 0, 4]);
  const blob = new Blob([view, view]);
  assert_equals(blob.size, 8);
  const view1 = new Uint16Array(view.buffer, 2);
  return new Blob([view1, view.buffer, view1]);
}, [0, 4, 0, 255, 0, 4, 0, 4], "Array with two bufferviews");
test_blob(() => {
  const view = new Uint8Array([0]);
  const blob = new Blob(["fo"]);
  return new Blob([view.buffer, blob, "foo"]);
}, { expected: "\0fofoo", type: "", desc: "Array with mixed types" });
test("options properties should be accessed in lexicographic order", () => {
  const accessed: string[] = [];
  new Blob([], {
    get type(): string { accessed.push("type"); return ""; },
    get endings(): "transparent" { accessed.push("endings"); return "transparent"; },
  });
  assert_strings_equals(accessed, ["endings", "type"]);
});
const none: BlobPropertyBag = {};
const bags: (BlobPropertyBag | undefined)[] = [undefined, none];
for (let i = 0; i < bags.length; i++) {
  const bag = bags[i];
  test_blob(() => new Blob([], bag), { expected: "", type: "", desc: "options " + String(i) + " use the defaults" });
  test_blob(() => new Blob(["\na\r\nb\n\rc\r"], bag), { expected: "\na\r\nb\n\rc\r", type: "", desc: "options " + String(i) + " use the defaults (newlines)" });
}
interface TypeCase { bytes: number[]; type: string; want: string }
const typeCases: TypeCase[] = [
  { bytes: [], type: "", want: "" },
  { bytes: [], type: "a", want: "a" },
  { bytes: [], type: "A", want: "a" },
  { bytes: [], type: "text/html", want: "text/html" },
  { bytes: [], type: "TEXT/HTML", want: "text/html" },
  { bytes: [], type: "text/plain;charset=utf-8", want: "text/plain;charset=utf-8" },
  { bytes: [], type: "\u00E5", want: "" },
  { bytes: [], type: "\uD801\uDC7E", want: "" },
  { bytes: [], type: " image/gif ", want: " image/gif " },
  { bytes: [], type: "\timage/gif\t", want: "" },
  { bytes: [], type: "image/gif;\u007f", want: "" },
  { bytes: [], type: "\u0130mage/gif", want: "" },
  { bytes: [], type: "\u0131mage/gif", want: "" },
  { bytes: [], type: "image/gif\u0000", want: "" },
  { bytes: [0x3C, 0x48, 0x54, 0x4D, 0x4C, 0x3E], type: "unknown/unknown", want: "unknown/unknown" },
  { bytes: [0x00, 0xFF], type: "text/plain", want: "text/plain" },
  { bytes: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], type: "image/png", want: "image/png" },
];
for (const c of typeCases) {
  test("Blob with type " + JSON.stringify(c.type), () => {
    const b = new Blob([new Uint8Array(c.bytes).buffer], { type: c.type });
    assert_equals(b.type, c.want);
  });
}

// @wpt FileAPI/blob/Blob-newobject.any.js
file("FileAPI/blob/Blob-newobject");
function fresh(name: string, call: (blob: Blob) => object): void {
  test("Blob." + name + "() returns [NewObject]", () => {
    const blob = new Blob(["PASS"]);
    assert_not_equals(call(blob), call(blob), "must return a new object");
  });
}
fresh("stream", (b) => b.stream());
fresh("text", (b) => b.text());
fresh("arrayBuffer", (b) => b.arrayBuffer());
fresh("bytes", (b) => b.bytes());

// @wpt FileAPI/blob/Blob-slice-overflow.any.js
file("FileAPI/blob/Blob-slice-overflow");
const long = "A".repeat(2000);
test("slice start is negative", () => {
  const blob = new Blob([long]);
  assert_equals(blob.slice(-1, blob.size).size, 1, "Blob slice size");
});
test("slice start is greater than blob size", () => {
  const blob = new Blob([long]);
  assert_equals(blob.slice(blob.size + 1, blob.size).size, 0, "Blob slice size");
});
test("slice end is negative", () => {
  const blob = new Blob([long]);
  assert_equals(blob.slice(blob.size - 2, -1).size, 1, "Blob slice size");
});
test("slice end is greater than blob size", () => {
  const blob = new Blob([long]);
  assert_equals(blob.slice(blob.size - 2, blob.size + 999).size, 2, "Blob slice size");
});

// @wpt FileAPI/blob/Blob-slice.any.js
// @dropped 1 slice(0, 0, null) is a type error
file("FileAPI/blob/Blob-slice");
test_blob(() => new Blob(["PASS"]).slice(), { expected: "PASS", type: "", desc: "no-argument Blob slice" });
interface Piece { start: number; end?: number; contents: string }
interface Table { blobs: BlobPart[]; pieces: Piece[] }
test("Slices", () => {
  const blob1 = new Blob(["squiggle"]);
  const blob2 = new Blob(["steak"], { type: "content/type" });
  test_blob(() => blob1, { expected: "squiggle", type: "", desc: "blob1." });
  test_blob(() => blob2, { expected: "steak", type: "content/type", desc: "blob2." });
  test_blob(() => new Blob(["abcd"]).slice(undefined, undefined, "content/type"), { expected: "abcd", type: "content/type", desc: "undefined start/end" });
  test_blob(() => new Blob(["abcd"]).slice(undefined, 2, "content/type"), { expected: "ab", type: "content/type", desc: "undefined start" });
  test_blob(() => new Blob(["abcd"]).slice(2, undefined, "content/type"), { expected: "cd", type: "content/type", desc: "undefined end" });
  test_blob(() => new Blob().slice(0, 0, undefined), { expected: "", type: "", desc: "undefined type" });
  test_blob(() => new Blob().slice(0, 0), { expected: "", type: "", desc: "no type" });
  const arrayBuffer = new ArrayBuffer(16);
  const int8View = new Int8Array(arrayBuffer);
  for (let i = 0; i < 16; i++) int8View[i] = i + 65;
  const testData: Table[] = [
    { blobs: ["PASSSTRING"], pieces: [{ start: -6, contents: "STRING" }, { start: -12, contents: "PASSSTRING" }, { start: 4, contents: "STRING" }, { start: 12, contents: "" },
      { start: 0, end: -6, contents: "PASS" }, { start: 0, end: -12, contents: "" }, { start: 0, end: 4, contents: "PASS" }, { start: 0, end: 12, contents: "PASSSTRING" }, { start: 7, end: 4, contents: "" }] },
    { blobs: ["abcd"], pieces: [{ start: 0.5, contents: "abcd" }, { start: 1.5, contents: "cd" }, { start: 2.5, contents: "cd" }, { start: 3.5, contents: "" },
      { start: 0, end: 0.5, contents: "" }, { start: 0, end: 1.5, contents: "ab" }, { start: 0, end: 2.5, contents: "ab" }, { start: 0, end: 3.5, contents: "abcd" }, { start: 1.5, end: 2.5, contents: "" }, { start: 1.5, end: 3.5, contents: "cd" }] },
    { blobs: ["foo", "bar", "baz"], pieces: [{ start: 0, end: 9, contents: "foobarbaz" }, { start: 0, end: 3, contents: "foo" }, { start: 3, end: 9, contents: "barbaz" }, { start: 6, end: 9, contents: "baz" },
      { start: 6, end: 12, contents: "baz" }, { start: 0, end: 9, contents: "foobarbaz" }, { start: 0, end: 11, contents: "foobarbaz" }, { start: 10, end: 15, contents: "" }] },
    { blobs: ["foo", blob1, "baz"], pieces: [{ start: 0, end: 3, contents: "foo" }, { start: 3, end: 11, contents: "squiggle" }, { start: 2, end: 4, contents: "os" }, { start: 10, end: 12, contents: "eb" }] },
    { blobs: [blob1, "foo", blob1], pieces: [{ start: 0, end: 8, contents: "squiggle" }, { start: 7, end: 9, contents: "ef" }, { start: 10, end: 12, contents: "os" }, { start: 1, end: 4, contents: "qui" }, { start: 12, end: 15, contents: "qui" }, { start: 40, end: 60, contents: "" }] },
    { blobs: [blob2, blob1, blob2], pieces: [{ start: 0, end: 5, contents: "steak" }, { start: 5, end: 13, contents: "squiggle" }, { start: 13, end: 18, contents: "steak" }, { start: 1, end: 3, contents: "te" }, { start: 6, end: 10, contents: "quig" }] },
    { blobs: [int8View, blob1, "foo"], pieces: [{ start: 0, end: 8, contents: "ABCDEFGH" }, { start: 8, end: 18, contents: "IJKLMNOPsq" }, { start: 17, end: 20, contents: "qui" }, { start: 4, end: 12, contents: "EFGHIJKL" }] },
    { blobs: [new Uint8Array(arrayBuffer, 3, 5), blob1, "foo"], pieces: [{ start: 0, end: 8, contents: "DEFGHsqu" }, { start: 8, end: 18, contents: "igglefoo" }, { start: 4, end: 12, contents: "Hsquiggl" }] },
    // upstream's first part is the number 3; it is written as the string it converts to
    { blobs: ["3", int8View, "foo"], pieces: [{ start: 0, end: 8, contents: "3ABCDEFG" }, { start: 8, end: 18, contents: "HIJKLMNOPf" }, { start: 17, end: 21, contents: "foo" }, { start: 4, end: 12, contents: "DEFGHIJK" }] },
    { blobs: [(new Uint8Array([0, 255, 0])).buffer, new Blob(["abcd"]), "efgh", "ijklmnopqrstuvwxyz"],
      pieces: [{ start: 1, end: 4, contents: "\uFFFD\u0000a" }, { start: 4, end: 8, contents: "bcde" }, { start: 8, end: 12, contents: "fghi" }, { start: 1, end: 12, contents: "\uFFFD\u0000abcdefghi" }] },
  ];
  for (let i = 0; i < testData.length; i++) {
    const data = testData[i]!;
    for (let j = 0; j < data.pieces.length; j++) {
      const piece = data.pieces[j]!;
      const label = String(i) + "," + String(j);
      test("Slicing test (" + label + ").", () => {
        const blob = new Blob(data.blobs);
        assert_true(blob instanceof Blob);
        assert_false(blob instanceof File);
        test_blob(() => piece.end === undefined ? blob.slice(piece.start) : blob.slice(piece.start, piece.end),
          { expected: piece.contents, type: "", desc: "Slicing test: slice (" + label + ")." });
      });
    }
  }
});
for (const type of ["\xFF", "te\x09xt/plain", "te\x00xt/plain", "te\x1Fxt/plain", "te\x7Fxt/plain"]) {
  test_blob(() => new Blob(["PASS"]).slice(0, 4, type), { expected: "PASS", type: "", desc: "Invalid contentType " + JSON.stringify(type) });
}
for (const type of ["te(xt/plain", "te)xt/plain", "te<xt/plain", "te>xt/plain", "te@xt/plain", "te,xt/plain", "te;xt/plain", "te:xt/plain", "te\\xt/plain", "te\"xt/plain", "te/xt/plain",
  "te[xt/plain", "te]xt/plain", "te?xt/plain", "te=xt/plain", "te{xt/plain", "te}xt/plain", "te\x20xt/plain", "TEXT/PLAIN", "text/plain;charset = UTF-8", "text/plain;charset=UTF-8"]) {
  test_blob(() => new Blob(["PASS"]).slice(0, 4, type), { expected: "PASS", type: type.toLowerCase(), desc: "Valid contentType " + JSON.stringify(type) });
}

// @wpt FileAPI/blob/Blob-stream.any.js
// garbageCollect() is left out: the two garbage collection tests only read the stream after dropping the blob.
file("FileAPI/blob/Blob-stream");
async function readAll(stream: ReadableStream<Uint8Array>): Promise<number[]> {
  const reader = stream.getReader();
  const out: number[] = [];
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    for (const v of r.value) out.push(v);
  }
  return out;
}
promise_test("Blob.stream()", async () => {
  const chunks = await readAll(new Blob(["PASS"]).stream());
  assert_equals(chunks.length, 4);
  for (let i = 0; i < chunks.length; i++) assert_equals(chunks[i], "PASS".charCodeAt(i));
});
promise_test("Blob.stream() empty Blob", async () => {
  assert_array_bytes(new Uint8Array(await readAll(new Blob().stream())), []);
});
const unusualList = [8, 241, 48, 123, 151];
for (const name of ["non-unicode input", "dropping the blob keeps the stream", "dropping the stream keeps the read"]) {
  promise_test("Blob.stream() " + name, async () => {
    const chunks = await readAll(new Blob([new Uint8Array(unusualList)]).stream());
    assert_array_bytes(new Uint8Array(chunks), unusualList);
  });
}
promise_test("Reading Blob.stream() with BYOB reader", async () => {
  const reader = new Blob([new Uint8Array(unusualList)]).stream().getReader({ mode: "byob" });
  const out: number[] = [];
  for (;;) {
    const r = await reader.read(new Uint8Array(64));
    if (r.done) break;
    for (const v of r.value) out.push(v);
  }
  assert_array_bytes(new Uint8Array(out), unusualList);
});

// @wpt FileAPI/blob/Blob-text.any.js
file("FileAPI/blob/Blob-text");
function reads(name: string, make: () => Blob, want: string): void {
  promise_test(name, async () => { assert_equals(await make().text(), want); });
}
const nfd = "\u0061\u030A";
const bad13 = new Uint8Array([192, 193, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255]);
const replaced13 = "\ufffd".repeat(13);
reads("Blob.text()", () => new Blob(["PASS"]), "PASS");
reads("empty blob data", () => new Blob(), "");
reads("multi-element array", () => new Blob(["P", "A", "SS"]), "PASS");
reads("non-unicode", () => new Blob([utf8(nfd)]), nfd);
reads("different charset param in type option", () => new Blob(["PASS"], { type: "text/plain;charset=utf-16le" }), "PASS");
reads("different charset param with non-ascii input", () => new Blob([utf8(nfd)], { type: "text/plain;charset=utf-16le" }), nfd);
reads("invalid utf-8 input", () => new Blob([bad13]), replaced13);
reads("strips a UTF-8 byte order mark", () => new Blob([new Uint8Array([0xEF, 0xBB, 0xBF, 0x50, 0x41, 0x53, 0x53])]), "PASS");
reads("strips only one BOM", () => new Blob([new Uint8Array([0xEF, 0xBB, 0xBF, 0xEF, 0xBB, 0xBF, 0x50])]), "\ufeffP");
reads("does not sniff UTF-16LE", () => new Blob([new Uint8Array([0xFF, 0xFE, 0x50, 0x00])]), "\ufffd\ufffdP\u0000");
reads("does not sniff UTF-16BE", () => new Blob([new Uint8Array([0xFE, 0xFF, 0x00, 0x50])]), "\ufffd\ufffd\u0000P");
reads("BOM split across parts", () => new Blob([new Blob([new Uint8Array([0xEF])]), new Uint8Array([0xBB, 0xBF, 0x50])]), "P");
reads("BOM in a later part stays", () => new Blob([new Blob([new Uint8Array([0x50])]), new Uint8Array([0xEF, 0xBB, 0xBF])]), "P\ufeff");
reads("sequence split across parts", () => new Blob([new Blob([new Uint8Array([0x50, 0xC3])]), new Uint8Array([0xA9])]), "P\u00e9");
reads("truncated sequence at the end", () => new Blob([new Blob([new Uint8Array([0x50])]), new Uint8Array([0xC3])]), "P\ufffd");
promise_test("Blob.text() concurrent reads", async () => {
  const blob = new Blob([bad13]);
  const results = await Promise.all([blob.text(), blob.text(), blob.text()]);
  for (const text of results) assert_equals(text, replaced13);
});

// @wpt FileAPI/file/File-constructor-endings.any.js
// @dropped 7 values outside "transparent" | "native" are type errors
file("FileAPI/file/File-constructor-endings");
for (const value of endingValues) {
  test("Valid endings value " + value, () => {
    assert_true(new File([], "name", { endings: value }) instanceof File, "Constructor should allow endings");
  });
}
test("Exception propagation from options", () => {
  const thrown = new Error("test");
  assert_throws_exactly(thrown, () => new File([], "name", { get endings(): "native" { throw thrown; } }), "File constructor should propagate exceptions");
});
test("The endings options property is used", () => {
  let got = false;
  new File([], "name", { get endings(): "native" { got = true; return "native"; } });
  assert_true(got, "The endings property was accessed during construction.");
});

// @wpt FileAPI/file/File-constructor.any.js
// @dropped 24 tests pass values or arities the types refuse, or reflect on globalThis
file("FileAPI/file/File-constructor");
function first(name: string, make: () => BlobPart[], size: number): void {
  test(name, () => {
    const f = new File(make(), "dummy");
    assert_true(f instanceof File);
    assert_equals(f.name, "dummy");
    assert_equals(f.size, size);
    assert_equals(f.type, "");
    const modified: unknown = f.lastModified;
    assert_not_equals(modified, "");
  });
}
first("empty fileBits", () => [], 0);
first("DOMString fileBits", () => ["bits"], 4);
first("Unicode DOMString fileBits", () => ["𝓽𝓮𝔁𝓽"], 16);
first("Empty Blob fileBits", () => [new Blob()], 0);
first("Blob fileBits", () => [new Blob(["bits"])], 4);
first("Empty File fileBits", () => [new File([], "world.txt")], 0);
first("File fileBits", () => [new File(["bits"], "world.txt")], 4);
first("ArrayBuffer fileBits", () => [new ArrayBuffer(8)], 8);
first("Typed array fileBits", () => [new Uint8Array([0x50, 0x41, 0x53, 0x53])], 4);
first("Various fileBits", () => ["bits", new Blob(["bits"]), new Blob(), new Uint8Array([0x50, 0x41]), new Uint16Array([0x5353]), new Uint32Array([0x53534150])], 16);
test("Custom @@iterator", () => {
  const parts: Iterable<string> = {
    [Symbol.iterator](): Iterator<string> {
      let i = 0;
      const values = ["ab", "cde"];
      return { next: (): IteratorResult<string> => i < values.length ? { done: false, value: values[i++]! } : { done: true, value: undefined } };
    },
  };
  const f = new File(parts, "dummy");
  assert_true(f instanceof File);
  assert_equals(f.name, "dummy");
  assert_equals(f.size, 5);
  assert_equals(f.type, "");
  const modified: unknown = f.lastModified;
  assert_not_equals(modified, "");
});
for (const c of [{ test: "Using fileName", name: "dummy" }, { test: "No replacement of special characters", name: "dummy/foo" }, { test: "Using empty string fileName", name: "" }]) {
  test(c.test, () => {
    const f = new File(["bits"], c.name);
    assert_true(f instanceof File);
    assert_equals(f.name, c.name);
  });
}
for (const c of [
  { type: "text/plain", want: "text/plain" }, { type: "text/plain;charset=UTF-8", want: "text/plain;charset=utf-8" }, { type: "TEXT/PLAIN", want: "text/plain" },
  { type: "𝓽𝓮𝔁𝓽/𝔭𝔩𝔞𝔦𝔫", want: "" }, { type: "ascii/nonprintable\u001F", want: "" }, { type: "ascii/nonprintable\u007F", want: "" },
  { type: "nonascii\u00EE", want: "" }, { type: "nonascii\u1234", want: "" }, { type: "nonparsable", want: "nonparsable" },
]) {
  test("Using type in File constructor: " + JSON.stringify(c.type), () => {
    const f = new File(["bits"], "dummy", { type: c.type });
    assert_true(f instanceof File);
    assert_equals(f.type, c.want);
  });
}
test("Using lastModified", () => {
  const f = new File(["bits"], "dummy", { lastModified: 42 });
  assert_true(f instanceof File);
  assert_equals(f.lastModified, 42);
});
test("Unusual but valid property bag: undefined", () => {
  assert_equals(new File(["bits"], "name.txt", undefined).size, 4, "Constructor should accept the property bag");
});

// @wpt FileAPI/support/send-file-formdata-helper.js
const kTestChars = "ABC~‾¥≈¤･・•∙·☼★星🌟星★☼·∙•・･¤≈¥‾~XYZ";
function upload(fileNameSource: string, fileBaseName: string): void {
  promise_test("Upload " + JSON.stringify(fileBaseName) + " (" + fileNameSource + ") with FormData", async () => {
    const formData = new FormData();
    const blob = new Blob([kTestChars], { type: "text/plain" });
    const part = new File([blob], fileBaseName, { type: blob.type });
    formData.append("filename", fileBaseName);
    formData.append(fileBaseName, "filename");
    formData.append("file", part, fileBaseName);
    const formDataText = await new Response(formData).text();
    const lines = formDataText.split("\r\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    assert_greater_than(lines.length, 2, "multipart form data must have at least 3 lines");
    const boundary = lines[0]!;
    assert_equals(lines[lines.length - 1], boundary + "--", "multipart form data must end with the boundary");
    const asValue = fileBaseName.replace(/\r\n?|\n/g, "\r\n");
    const asName = asValue.replace(/[\r\n"]/g, (m: string) => encodeURIComponent(m));
    const asFilename = fileBaseName.replace(/[\r\n"]/g, (m: string) => encodeURIComponent(m));
    const expectedText = [
      boundary, "Content-Disposition: form-data; name=\"filename\"", "", asValue,
      boundary, "Content-Disposition: form-data; name=\"" + asName + "\"", "", "filename",
      boundary, "Content-Disposition: form-data; name=\"file\"; filename=\"" + asFilename + "\"", "Content-Type: text/plain", "", kTestChars,
      boundary + "--",
    ].join("\r\n");
    assert_equals(formDataText.slice(0, expectedText.length), expectedText, "multipart-shaped form data");
  });
}
const prefix = "file-for-upload-in-form-";

// @wpt FileAPI/file/send-file-formdata-controls.any.js
file("FileAPI/file/send-file-formdata-controls");
upload("ASCII", prefix + "NUL-[\0].txt");
upload("ASCII", prefix + "BS-[\b].txt");
upload("ASCII", prefix + "VT-[\v].txt");
upload("ASCII", prefix + "LF-[\n].txt");
upload("ASCII", prefix + "LF-CR-[\n\r].txt");
upload("ASCII", prefix + "CR-[\r].txt");
upload("ASCII", prefix + "CR-LF-[\r\n].txt");
upload("ASCII", prefix + "HT-[\t].txt");
upload("ASCII", prefix + "FF-[\f].txt");
upload("ASCII", prefix + "DEL-[\x7F].txt");
upload("ASCII", prefix + "ESC-[\x1B].txt");
upload("ASCII", prefix + "SPACE-[ ].txt");

// @wpt FileAPI/file/send-file-formdata-punctuation.any.js
file("FileAPI/file/send-file-formdata-punctuation");
upload("ASCII", prefix + "QUOTATION-MARK-[\x22].txt");
upload("ASCII", "\"file-for-upload-in-form-double-quoted.txt\"");
upload("ASCII", prefix + "REVERSE-SOLIDUS-[\\].txt");
upload("ASCII", prefix + "EXCLAMATION-MARK-[!].txt");
upload("ASCII", prefix + "DOLLAR-SIGN-[$].txt");
upload("ASCII", prefix + "PERCENT-SIGN-[%].txt");
upload("ASCII", prefix + "AMPERSAND-[&].txt");
upload("ASCII", prefix + "APOSTROPHE-['].txt");
upload("ASCII", prefix + "LEFT-PARENTHESIS-[(].txt");
upload("ASCII", prefix + "RIGHT-PARENTHESIS-[)].txt");
upload("ASCII", prefix + "ASTERISK-[*].txt");
upload("ASCII", prefix + "PLUS-SIGN-[+].txt");
upload("ASCII", prefix + "COMMA-[,].txt");
upload("ASCII", prefix + "FULL-STOP-[.].txt");
upload("ASCII", prefix + "SOLIDUS-[/].txt");
upload("ASCII", prefix + "COLON-[:].txt");
upload("ASCII", prefix + "SEMICOLON-[;].txt");
upload("ASCII", prefix + "EQUALS-SIGN-[=].txt");
upload("ASCII", prefix + "QUESTION-MARK-[?].txt");
upload("ASCII", prefix + "CIRCUMFLEX-ACCENT-[^].txt");
upload("ASCII", prefix + "LEFT-SQUARE-BRACKET-[[].txt");
upload("ASCII", prefix + "RIGHT-SQUARE-BRACKET-[]].txt");
upload("ASCII", prefix + "LEFT-CURLY-BRACKET-[{].txt");
upload("ASCII", prefix + "VERTICAL-LINE-[|].txt");
upload("ASCII", prefix + "RIGHT-CURLY-BRACKET-[}].txt");
upload("ASCII", prefix + "TILDE-[~].txt");
upload("ASCII", "'file-for-upload-in-form-single-quoted.txt'");

// @wpt FileAPI/file/send-file-formdata-utf-8.any.js
file("FileAPI/file/send-file-formdata-utf-8");
upload("ASCII", "file-for-upload-in-form.txt");
upload("x-user-defined", prefix + "\uF7F0\uF793\uF783\uF7A0.txt");
upload("windows-1252", prefix + "â˜ºðŸ˜‚.txt");
upload("JIS X 0201 and JIS X 0208", prefix + "★星★.txt");
upload("Unicode", prefix + "☺😂.txt");
upload("Unicode", prefix + kTestChars + ".txt");

// @wpt FileAPI/file/send-file-formdata.any.js
file("FileAPI/file/send-file-formdata");
upload("ASCII", "file-for-upload-in-form.txt");

run();
