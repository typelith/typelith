import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEnv } from "node:util";
import "../../host-node/src/ts-loader.mjs";

const { writeDynamic } = await import("../src/lith/serde-dynamic.ts");
// The one of the browser; that of the runtime is tested with programs (e2e-serde)
const { JsonStringWriter } = await import("../../web/src/json.ts");
const { json5Reader, dotenvReader } = await import("../src/lith/serde-text.ts");
const { SerdeError, inputText } = await import("../src/lith/serde-cursor.ts");

test("JSON5 configuration syntax including identifier escapes, continuations and trailing commas", () => {
  const input = "/* build */ {unquoted: 'and you can quote me on that',\n" +
    "  singleQuotes: 'I can use \"double quotes\" here', // line comment\n" +
    "  lineBreaks: \"Look, Mom! \\\r\nNo '\\n's!\", hexadecimal: 0xdeCaf, " +
    "  leadingDecimalPoint: .8675309, andTrailing: 8675309., positiveSign: +1," +
    "  \\u03c0: -0X0a, $data: [null, 'a\\x20b',true, false, -.2E+2,], }";
  assert.deepEqual(json5Reader(input).readAny(), {
    unquoted: "and you can quote me on that",
    singleQuotes: 'I can use "double quotes" here',
    lineBreaks: "Look, Mom! No '\n's!",
    hexadecimal: 0xdecaf,
    leadingDecimalPoint: 0.8675309,
    andTrailing: 8675309,
    positiveSign: 1,
    π: -10,
    $data: [null, "a b", true, false, -20],
  });
});

test("JSON and JSON5 writer separators, escaping and exceptional numbers", () => {
  const key = "a\"\\\t";
  const values = [NaN, Infinity, -Infinity, 0.25, [], {}, "🚀", null, true, "9007199254740993", "AP8="];
  for (const strict of [true, false]) {
    const w = strict ? new JsonStringWriter() : new JsonStringWriter(false);
    w.beginMap(2);
    w.writeKey(key);
    w.beginArray(values.length);
    w.writeFloat(NaN, 64);
    w.writeFloat(Infinity, 64);
    w.writeFloat(-Infinity, 64);
    w.writeFloat(0.25, 64);
    w.beginArray(0);
    w.endArray();
    w.beginMap(0);
    w.endMap();
    w.writeString("🚀");
    w.writeNull();
    w.writeBool(true);
    w.writeInteger(9007199254740993n);
    w.writeBytes(new Uint8Array([0, 255]));
    w.endArray();
    w.writeKeyRaw('"x":');
    w.writeBool(false);
    w.endMap();
    const expected = { [key]: values, x: false };
    if (!strict) {
      assert.deepEqual(json5Reader(w.finish()).readAny(), expected);
    } else assert.equal(w.finish(), JSON.stringify(expected));
  }
  const special = new JsonStringWriter(false);
  special.writeFloat(Infinity, 64);
  assert.equal(special.finish(), "Infinity");
});

test("JSON5 rejects malformed literals and invalid structure", () => {
  for (const text of ["", "/*", "true false", "1e", "0b11", "01", ".e3", "0x", "'\\xZZ'", "'\\02'",
    "'line\nbreak'", "{\\u0031:1}", "{1:2}", "[,]", "{a:1 b:2}", "{a:1,,}", "[1,2", "[]!"]) {
    assert.throws(() => json5Reader(text), SerdeError, text);
  }
});

test("syntax errors use UTF-8 offsets", () => {
  assert.throws(() => json5Reader("['é' ?]"), { name: "SerdeError", offset: 6 });
  assert.throws(() => dotenvReader("A=é\nB"), { name: "SerdeError", path: "$.B", offset: 6 });
});

test("dotenv string values match node:util.parseEnv", () => {
  const input = "# header\nexport PORT=0080\nACTIVE=true # comment\nEMPTY=\n" +
    "NAME = '  #1  '\nTOKEN=a=b\nMESSAGE=\"first\nsecond\"\nMULTI=\"three\\nfour\"\n";
  assert.deepEqual({ ...dotenvReader(input).readAny() }, { ...parseEnv(input) });
  assert.deepEqual(dotenvReader("S='a\\'b'\r\nD=\"c\\\"d\" # tail").readAny(), { S: "a'b", D: 'c"d' });
});

function envValue(value) {
  const reader = dotenvReader("VALUE=" + value);
  reader.openMap();
  assert.equal(reader.readString(), "VALUE");
  return reader;
}

test("dotenv conversion is target-directed, finite and checked", () => {
  assert.equal(envValue("0080").readString(), "0080");
  assert.equal(envValue("0080").readFloat(64), 80);
  assert.equal(envValue("-1.2e+2").readFloat(64), -120);
  assert.equal(envValue("true").readBool(), true);
  assert.equal(envValue("false").readBool(), false);
  for (const value of ["", "NaN", "Infinity", "1e400", "9007199254740993", "0x40", "12px"]) {
    assert.throws(() => envValue(value).readFloat(64), SerdeError, value);
  }
  for (const value of ["1", "falsey", ""]) assert.throws(() => envValue(value).readBool(), SerdeError);
  for (const text of ["=value", "9KEY=v", "K", "K='a", 'K="a" tail']) {
    assert.throws(() => dotenvReader(text), SerdeError, text);
  }
});

// Node 26 BigInt("") === 0n, BigInt("  ") === 0n and BigInt("0x10") === 16n are ECMAScript
// StringToBigInt rules; the serde wire contract for bigint text is the narrower [+-]?[0-9]+.
test("bigint text on the wire is decimal digits only", () => {
  assert.equal(BigInt(""), 0n);
  assert.equal(BigInt("0x10"), 16n);
  for (const bad of ["", "   ", " 7", "7 ", "0x10", "0o7", "0b1", "1_0", "1n", "-", "+", "1.5", "１２"]) {
    assert.throws(() => json5Reader(JSON.stringify(bad)).readInteger(), SerdeError, JSON.stringify(bad));
  }
  for (const [text, want] of [["0", 0n], ["-0", 0n], ["+5", 5n], ["123456789012345678901", 123456789012345678901n], ["-42", -42n]]) {
    assert.equal(json5Reader(JSON.stringify(text)).readInteger(), want, text);
  }
});

test("a value of unknown type is written as JSON.stringify writes it, or refused", () => {
  const named = { toJSON(key) { return "at " + key; } };
  const self = { a: 1, toJSON() { return this; } };
  const once = { toJSON: () => ({ b: 2, toJSON: () => 3 }) };
  const values = [new Date(0), new URL("http://a"), { a: 1, b: undefined, f() {} }, [undefined, () => 1], { d: [new Date(0)] },
    self, once, named, { x: named, y: [named], z: { toJSON() {} } }, [{ toJSON() {} }]];
  for (const value of values) {
    const w = new JsonStringWriter();
    writeDynamic(w, value);
    assert.equal(w.finish(), JSON.stringify(value));
  }
  for (const value of [new Map([[1, 2]]), new Set([1])]) assert.throws(() => writeDynamic(new JsonStringWriter(), value), SerdeError);
  const loop = { list: [] };
  loop.list.push(loop);
  assert.throws(() => writeDynamic(new JsonStringWriter(), loop), /expected a value that does not contain itself/);
  const twice = [1];
  const w = new JsonStringWriter();
  writeDynamic(w, [twice, twice]);
  assert.equal(w.finish(), "[[1],[1]]", "a value that is there twice is no cycle");
});

test("JSON bytes may start with a byte order mark", () => {
  assert.equal(inputText(new Uint8Array([0xef, 0xbb, 0xbf, 0x31])), "1");
});
