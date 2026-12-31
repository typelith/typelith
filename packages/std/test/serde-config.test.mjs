import assert from "node:assert/strict";
import { test } from "node:test";
import "../../host-node/src/ts-loader.mjs";

const { FieldTable, SerdeError } = await import("../src/lith/serde-cursor.ts");
const { tomlReader, tomlWriter, yamlReader } = await import("../src/lith/serde-config.ts");

const toml = text => tomlReader(text).readAny();
const yaml = text => yamlReader(text).readAny();

// TOML v1.0.0 Example, Array of Tables, Integer, String and Offset Date-Time
// vectors. Offset date-times use ISO text in the serde data model.
test("TOML reference example and dotted/quoted paths", () => {
  assert.deepEqual(toml(String.raw`
title = "TOML Example"
[owner]
name = "Tom Preston-Werner"
dob = 1979-05-27T07:32:00-08:00
[database]
enabled = true
ports = [ 8000, 8001, 8002, # ports
]
data = [ ["delta", "phi"], [3.14] ]
temp_targets = { cpu = 79.5, case = 72.0 }
[servers.alpha]
ip = "10.0.0.1"
[servers.beta]
ip = "10.0.0.2"
[servers]
"a.b".'c.d' = "literal #\U0001F34E"
`), {
    title: "TOML Example",
    owner: { name: "Tom Preston-Werner", dob: "1979-05-27T07:32:00-08:00" },
    database: { enabled: true, ports: [8000, 8001, 8002], data: [["delta", "phi"], [3.14]], temp_targets: { cpu: 79.5, case: 72 } },
    servers: { alpha: { ip: "10.0.0.1" }, beta: { ip: "10.0.0.2" }, "a.b": { "c.d": "literal #🍎" } },
  });
});

test("TOML array headers select the last element at every nesting level", () => {
  assert.deepEqual(toml(`[[fruits]]
name = 'apple'
[fruits.physical]
color = "red"
[[fruits.varieties]]
name = 'red delicious'
[[fruits.varieties]]
name = 'granny smith'
[[fruits]]
name = 'banana'
[[fruits.varieties]]
name = 'plantain'`), {
    fruits: [
      { name: "apple", physical: { color: "red" }, varieties: [{ name: "red delicious" }, { name: "granny smith" }] },
      { name: "banana", varieties: [{ name: "plantain" }] },
    ],
  });
});

test("TOML exact integers, multiline strings, times and non-finite values", () => {
  assert.deepEqual(toml(String.raw`
numbers = [0xDEAD_BEEF, 0o755, 0b1101_0010, +1_000, -1.2e-3, 9223372036854775807, nan, -inf]
str = """
The quick brown \
  fox"""
raw = '''
C:\Users\name'''
tim = 07:32:00.999999
`.replaceAll("\n", "\r\n")), {
    numbers: [0xdeadbeef, 0o755, 210, 1000, -0.0012, 9223372036854775807n, NaN, -Infinity],
    str: "The quick brown fox", raw: String.raw`C:\Users\name`, tim: "07:32:00.999999",
  });
});

test("TOML rejects duplicate tables, closed inline tables, invalid scalars and bad separators", () => {
  for (const s of [
    "a.b=1\n[a]", "[a]\n[a]", "a.b=1\na.b=2", "x={}\nx.y=1", "a=[]\n[[a]]", "x={a=1,}",
    "a=01", "a=1_", "a=1.", "a=+0x11", "a=9223372036854775808", "a=2023-02-29", "a=12:60:00",
    'a="\\ud800"', "a='x'\rb=1", "a=null", 'a="x" b=1', "a=[1 2]", "x=[", "a=1\n=2",
  ]) assert.throws(() => toml(s), SerdeError, s);
});

test("TOML writer emits scalar, byte, table and array syntax accepted by TOML 1.0", () => {
  const w = tomlWriter();
  w.beginMap(3);
  w.writeKey("a.b"); w.beginArray(3);
  w.writeInteger(-9223372036854775808n);
  w.beginMap(1); w.writeKey("lua"); w.writeBool(true); w.endMap();
  w.beginArray(0); w.endArray();
  w.endArray();
  w.writeKey("s"); w.writeString("x\n\"\x7f");
  w.writeKey("bytes"); w.writeBytes(new Uint8Array([0, 255]));
  w.endMap();
  assert.equal(w.finish(), '"a.b" = [-9223372036854775808, {lua = true}, []]\ns = "x\\n\\"\\u007f"\nbytes = "AP8="');
  assert.deepEqual(toml(w.finish()), { "a.b": [-9223372036854775808n, { lua: true }, []], s: "x\n\"\x7f", bytes: "AP8=" });
  assert.throws(() => tomlWriter().writeNull(), SerdeError);
  assert.throws(() => tomlWriter().writeFloat(1, 64), SerdeError);
});

// YAML 1.2.2 examples 2.4, 2.6, 2.13 and 2.14 and core schema §10.3.
test("YAML block sequence of mappings and flow collections", () => {
  assert.deepEqual(yaml(`---
- name: Mark McGwire
  hr: 65
  avg: 0.278
- name: Sammy Sosa
  hr: 63
  avg: 0.288
...`), [
    { name: "Mark McGwire", hr: 65, avg: 0.278 },
    { name: "Sammy Sosa", hr: 63, avg: 0.288 },
  ]);
  assert.deepEqual(yaml(`name: 'it''s #safe' # comment
on: [yes, no, on, off, Null, ~, false, TRUE, 0o12, 0xA, .25, 1e3, .NaN, -.inf]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
    - uses: actions/checkout@v4
    - run: echo hello
      env: {CI: true, ports: [80, 443], url: "https://test#ok"}
`), {
    name: "it's #safe",
    on: ["yes", "no", "on", "off", null, null, false, true, 10, 10, 0.25, 1000, NaN, -Infinity],
    jobs: { build: { "runs-on": "ubuntu-latest", steps: [
      { uses: "actions/checkout@v4" },
      { run: "echo hello", env: { CI: true, ports: [80, 443], url: "https://test#ok" } },
    ] } },
  });
});

test("YAML block text, empty values, scalar identity and folding", () => {
  assert.deepEqual(yaml(`a: |
  one
  # two
b: >-
  one
  two

  three
c:
d: "true"
`), { a: "one\n# two\n", b: "one two\nthree", c: null, d: "true" });
});

test("YAML rejects duplicate keys, indentation errors, aliases and broken flow delimiters", () => {
  for (const s of ["a: 1\na: 2", "a:\n  b: true\n c: 3", "a: [1, 2", "a: &x 1", "a: *x", "a: {b: 1,b: 2}"]) {
    assert.throws(() => yaml(s), SerdeError, s);
  }
});

test("typed config cursor skips unknown trees and reads safe and wide integers exactly", () => {
  const fields = new FieldTable(["small", "wide", "bytes", "π"]);
  for (const reader of [
    tomlReader('unknown = [{a = 1}]\nsmall = 42\nwide = 9007199254740993\nbytes = "AP8="\n"π" = 3.14'),
    yamlReader("unknown: [{a: 1}]\nsmall: 42\nwide: 9007199254740993\nbytes: AP8=\nπ: 3.14"),
  ]) {
    const map = reader.openMap();
    assert.equal(reader.mapNextField(map, fields), -1);
    reader.skip();
    assert.equal(reader.mapNextField(map, fields), 0);
    assert.equal(reader.readInteger(), 42n);
    assert.equal(reader.mapNextField(map, fields), 1);
    assert.equal(reader.readInteger(), 9007199254740993n);
    assert.equal(reader.mapNextField(map, fields), 2);
    assert.deepEqual(reader.readBytes(), new Uint8Array([0, 255]));
    assert.equal(reader.mapNextField(map, fields), 3);
    assert.equal(reader.readFloat(64), 3.14);
    assert.equal(reader.mapNextField(map, fields), -2);
    reader.finish();
  }
});

// YAML 1.2.2 §9.1.4 / §9.2: a document end marker with nothing before it is an empty document.
test("YAML empty documents are null, not the text of the end marker", () => {
  for (const s of ["---\n...\n", "---\n...", "...\n", "---\n", "---"]) assert.equal(yaml(s), null, JSON.stringify(s));
});

// YAML 1.2.2 §7.3.1 (example 7.5 "Double Quoted Line Breaks"): an escaped line break is dropped together with the
// next line's indentation; each following empty line folds to one line feed. White space before the backslash stays.
test("YAML double-quoted scalars accept an escaped line break", () => {
  const cases = [
    ['"a\\\n  b"', "ab"],
    ['"a  \\\n  b"', "a  b"],
    ['"a\\\n\n  b"', "a\nb"],
    ['"a\\\n\n\n  b"', "a\n\nb"],
    ['- "a\\\n  b"', ["ab"]],
    ['k: "x\\\n   y"', { k: "xy" }],
  ];
  for (const [src, want] of cases) assert.deepEqual(yaml(src), want, JSON.stringify(src));
  assert.throws(() => yaml('"a\\q"'), SerdeError);
});

test("TOML accepts a leading BOM and CRLF but rejects bare CR even in a comment", () => {
  assert.throws(() => toml("a=1 # bad\rb=2"), SerdeError);
  assert.deepEqual(toml("\ufeffa=1\r\nb=2\r\nc=3"), { a: 1, b: 2, c: 3 });
});

// YAML 1.2.2 §6.5 and §7.3: a line break inside a plain or quoted scalar folds to one space, and each empty line
// to one line feed. White space around the break is not content; continuation lines are indented past the parent.
test("YAML plain and quoted scalars fold over lines", () => {
  const cases = [
    ["a\nb  \n  c\nd\n\ne\n", "a b c d\ne"],
    ["---\n---word1\nword2\n", "---word1 word2"],
    ["plain:\n  This unquoted scalar\n  spans many lines.\n\nquoted: \"So does this\n  quoted scalar.\\n\"\n",
      { plain: "This unquoted scalar spans many lines.", quoted: "So does this quoted scalar.\n" }],
    ["a: b\n c\nd:\n e\n  f\n", { a: "b c", d: "e f" }],
    ["- single multiline\n - sequence entry\n", ["single multiline - sequence entry"]],
    ["\" 1st non-empty\n\n 2nd non-empty \n\t3rd non-empty \"\n", " 1st non-empty\n2nd non-empty 3rd non-empty "],
    ["' 1st non-empty\n\n 2nd non-empty \n 3rd non-empty '\n", " 1st non-empty\n2nd non-empty 3rd non-empty "],
    ["\"trailing\\t\n    tab\"", "trailing\t tab"],
    ["\"a\n...x\nb\"\n", "a ...x b"],
    ["k: ['two\n  lines', plain\n  text]\nl: {multi\n  line: 1}\n", { k: ["two lines", "plain text"], l: { "multi line": 1 } }],
  ];
  for (const [src, want] of cases) assert.deepEqual(yaml(src), want, JSON.stringify(src));
  // A block scalar that is the node itself is indented against the parent, not against its own column.
  assert.deepEqual(yaml("- |\n  one\n  two\n- >\n  three\n"), ["one\ntwo\n", "three\n"]);
  assert.equal(yaml("--- >\nfolded\ntext\n...\n"), "folded text\n");
  for (const s of [
    "a: b\n  c: d", "a: b\n  c:", "k: \"a\nb\"", "k: 'a\n...\n'", "\"a\n---\nb\"", "a: one # comment\n  two",
    "a: one\n # comment\n  two", "a: one\ntwo", "a: one\n\ttwo", "\"multi\n line\": 1", "? a\n? b\n",
  ]) assert.throws(() => yaml(s), SerdeError, JSON.stringify(s));
});

// YAML 1.2.2 §8.1: in block text a line of spaces past the indentation is content, a line that starts with a tab is
// "more indented" and keeps its breaks, and leading empty lines must not be deeper than the first text line.
test("YAML block text keeps white space past the indentation", () => {
  const cases = [
    ["|\n \n  \n  literal\n   \n  \n  text\n", "\n\nliteral\n \n\ntext\n"],
    ["k: |\n  x\n   \n", { k: "x\n \n" }],
    ["k: |\n  x\n   ", { k: "x\n \n" }],
    ["- |+\n   ", ["\n"]],
    [">\n  foo \n \n  \t bar\n\n  baz\n", "foo \n\n\t bar\n\nbaz\n"],
    ["- >\n \t\n detected\n", ["\t\ndetected\n"]],
  ];
  for (const [src, want] of cases) assert.deepEqual(yaml(src), want, JSON.stringify(src));
  for (const s of ["k: >\n \n  \n   \n invalid\n", "k: |\n     \n  more\n", "k: >\n \n  \n   \n # comment\n"]) {
    assert.throws(() => yaml(s), SerdeError, JSON.stringify(s));
  }
});

// YAML 1.2.2 §7.3.3: "- " and "? " do not start a plain scalar. A block list cannot open on the line of its key,
// and an explicit key is outside the subset: both are refused rather than read as text.
test("YAML refuses a plain scalar that starts with a block indicator", () => {
  for (const s of ["key: - a\n     - b\n", "key: - a", "- [-, -]", "[-]", "? a", "?\tkey:", "? a: 1"]) {
    assert.throws(() => yaml(s), SerdeError, JSON.stringify(s));
  }
  assert.deepEqual(yaml("[-1, -a, ?b]"), [-1, "-a", "?b"]);
});
