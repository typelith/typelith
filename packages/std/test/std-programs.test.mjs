import { sym } from "../../compiler/src/emit/ir/m5-mangle.ts";
import { it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs, styleText, inspect } from "node:util";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";

function build(t, source, release = false) {
  const dir = mkdtempSync(join(tmpdir(), "std2-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.ts");
  const bin = join(dir, "main");
  writeFileSync(file, source);
  buildProgram([file, "-o", bin, ...(release ? ["--release"] : [])]);
  return bin;
}
function output(bin) {
  return runProgram(bin, [], { timeout: 15000 }).trimEnd();
}

const cliConfig = { args: ["-vv", "-nJoe", "--tag=A", "--tag", "B", "--", "-x"], allowPositionals: true,
  options: { verbose: { short: "v", type: "boolean" }, name: { short: "n", type: "string" }, tag: { type: "string", multiple: true } } };
const edgeConfig = { args: ["--no-color", "-x", "--"], strict:false, tokens:true, allowNegative:true,
  options: {color:{type:"boolean"}} };
const wideInput = ["👩‍💻","❤️","🇺🇸","👨‍👩‍👧","a‍b","👍🏼","界","é","©️","\x1b[31mx\x1b[0m"];

// Programs that share one dev binary; each test runs its own process.
const cases = caseBinary({
  "charset": `
    import { encode, decode, detectBom, CharsetDecoder, domainToASCII, domainToUnicode } from "lith:encoding";
    export function run() {
      for (const label of ["gb18030", "shift_jis"]) {
        const value = label === "gb18030" ? "你好😀" : "こん";
        const bytes = encode(value, label);
        const decoder = new CharsetDecoder(label);
        console.log(bytes.join(","), decode(bytes, label),
          decoder.decode(bytes.subarray(0, 1), {stream:true}) + decoder.decode(bytes.subarray(1)));
      }
      console.log(detectBom(new Uint8Array([255,254])), decode(encode("你好", "utf-16be"), "utf-16be"));
      console.log(domainToASCII("bücher.de"), domainToUnicode("xn--bcher-kva.de"));
      try { encode("x", "not-a-charset"); } catch (e) { console.log(e instanceof RangeError); }
      try { decode(new Uint8Array([196]), "gb18030", {fatal:true}); } catch (e) { console.log(e instanceof TypeError); }
    }
  `,
  "codecs": String.raw`
    import { CharsetEncoderStream, CharsetDecoderStream, Base64EncoderStream, Base64DecoderStream,
      HexEncoderStream, HexDecoderStream } from "lith:encoding";
    export function run() {
      function chunks(parts: string[]): ReadableStream<string> {
        return new ReadableStream<string>({ start(c) { for (const part of parts) c.enqueue(part); c.close(); } });
      }
      async function collect(stream: ReadableStream<string>): Promise<void> {
        let result = "";
        for await (const part of stream) result += part;
        console.log(result);
      }
      async function run(): Promise<void> {
        await collect(chunks(["你\ud83d", "\ude00好"]).pipeThrough(new CharsetEncoderStream("gb18030"))
          .pipeThrough(new CharsetDecoderStream("gb18030")));
        await collect(chunks(["Y", "WJj", "ZA", "=="]).pipeThrough(new Base64DecoderStream()).pipeThrough(new HexEncoderStream()));
        await collect(chunks(["6", "1626", "364"]).pipeThrough(new HexDecoderStream()).pipeThrough(new Base64EncoderStream()));
      }
      run();
    }
  `,
  "framing": String.raw`
    import { TextLineStream, JsonLinesStream, ServerSentEventStream } from "lith:encoding";
    export function run() {
      function chunks(parts: string[]): ReadableStream<string> {
        return new ReadableStream<string>({ start(c) { for (const part of parts) c.enqueue(part); c.close(); } });
      }
      async function run(): Promise<void> {
        for await (const line of chunks(["a\r", "", "\nb\n", "c"]).pipeThrough(new TextLineStream())) console.log(line);
        for await (const item of chunks(['{"n":', '42}\r', '\ntrue']).pipeThrough(new JsonLinesStream())) console.log(JSON.stringify(item));
        for await (const e of chunks(["\ufeff:comment\rid: a\r","\nevent: add\ndata: 1\r","\ndata: 2\n\n","data:\r\rdata: lost"]).pipeThrough(new ServerSentEventStream())) {
          console.log(e.id, e.event, JSON.stringify(e.data));
        }
      }
      run();
    }
  `,
  "cli": `
    import { parseArgs, styleText, stringWidth, inspect, isDeepStrictEqual } from "lith:cli";
    export function run() {
      const result = parseArgs(${JSON.stringify(cliConfig)});
      console.log(JSON.stringify(result.values), JSON.stringify(result.positionals));
      console.log(styleText(["bold", "red"], "x", {validateStream:false}));
      console.log(stringWidth("a界😀e\\u0301"));
      console.log(inspect({x: [1, "hi"]}));
      console.log(isDeepStrictEqual({x:[1]},{x:[1]}),isDeepStrictEqual({x:[1]},{x:[2]}));
      try { parseArgs({args:["--unknown"]}); } catch(e) { console.log(e instanceof TypeError); }
    }
  `,
  "cli-edges": `
    import {parseArgs,stringWidth,styleText,inspect} from "lith:cli";
    export function run() {
      const args = parseArgs(${JSON.stringify(edgeConfig)});
      console.log(JSON.stringify(args.values), JSON.stringify(args.tokens));
      for (const s of ${JSON.stringify(wideInput)}) console.log(stringWidth(s));
      console.log(styleText(["bgRedBright","underline"],"hi",{validateStream:false}));
      console.log(inspect({n:{x:123}}, {depth:0}));
    }
  `,
  "calendars": `
    export function run() {
      for (const id of ["gregory","japanese","buddhist","hebrew","persian","coptic","roc","islamic-civil","chinese"]) {
        const d = new Temporal.PlainDate(2024, 3, 1, id);
        console.log(id, d.era, d.eraYear, d.year, d.monthCode, d.weekOfYear);
        console.log(d.add({ months: 1 }).toString(), d.subtract({years: 1}).toString());
      }
      const d = new Temporal.PlainDate(2019, 4, 30, "japanese");
      console.log(d.era, d.eraYear, d.add({days:1}).era, d.add({days:1}).eraYear);
      try { d.add({ years: 4294967295 }); } catch (e) { console.log(e instanceof RangeError); }
    }
  `,
  "wall-time": `
    export function run() {
      for (const text of ["2024-03-10T02:30", "2024-11-03T01:30", "2024-11-03T04:00"]) {
        const dt = Temporal.PlainDateTime.from(text);
        for (const disambiguation of ["earlier","later","compatible","reject"]) {
          try {
            const z = dt.toZonedDateTime("America/New_York", {disambiguation});
            console.log(z.toString(), z.hoursInDay, z.startOfDay().toString());
          } catch (e) { console.log(e instanceof RangeError); }
        }
      }
    }
  `,
  "durations": `
    export function run() {
      const d = Temporal.Duration.from("P1DT2H3M4.123456789S");
      console.log(d.add("-PT5H").toString(), d.total("seconds"), d.round("minute").toString());
      console.log(Temporal.Duration.compare("PT60M","PT1H"), d.subtract("P2D").toString());
      const tm = Temporal.PlainTime.from("23:59:59.999999999");
      console.log(tm.round("second").toString(), tm.until("02:03").toString());
      const dt = Temporal.PlainDateTime.from("1969-12-31T23:59:59.999999999");
      console.log(dt.round("minute").toString(),dt.until("1970-01-02T00:00").toString());
      for (const mode of ["ceil","floor","trunc","expand","halfEven","halfExpand","halfFloor","halfCeil","halfTrunc"]) {
        const options = {smallestUnit:"second", roundingMode:mode};
        console.log(new Temporal.Instant(-1500000000n).round(options).toString(),
          Temporal.Duration.from("-PT1.5S").round(options).toString());
      }
      try { tm.round({smallestUnit:"minute",roundingIncrement:7}); } catch(e) { console.log(e instanceof RangeError); }
    }
  `,
  "partial-dates": `
    export function run() {
      const day = Temporal.PlainDate.from("2024-02-29");
      const ym = day.toPlainYearMonth();
      const md = day.toPlainMonthDay();
      console.log(ym.add({months:1}).toString(), ym.subtract({months:1}).toString(), ym.equals("2024-02"));
      console.log(Temporal.PlainYearMonth.from("1225-01").toString(), Temporal.PlainYearMonth.from("0101-12").toString());
      try { ym.subtract({days:1}); } catch(e) { console.log(e instanceof RangeError); }
      console.log(md.equals("--02-29"), md.toPlainDate({year:2023}).toString());
      const a = Temporal.ZonedDateTime.from("2024-03-10T01:30-0500[America/New_York]");
      const b = Temporal.ZonedDateTime.from("2024-03-10T03:30-04:00[America/New_York]");
      console.log(a.until(b).toString(), b.since(a).toString(), Temporal.ZonedDateTime.compare(a,b));
      console.log(day.toZonedDateTime("UTC").toString(), a.toPlainDateTime().withPlainTime("09:21").toString());
      try { Temporal.ZonedDateTime.from("2024-03-10T03:30-05:00[America/New_York]"); }
      catch(e) { console.log(e instanceof RangeError); }
    }
  `,
});
const printed = name => cases.run(name).trimEnd();

it("charset vectors, split sequences, BOM, invalid labels and IDNA", () => {
  assert.equal(printed("charset"), "196,227,186,195,148,57,252,54 你好😀 你好😀\n130,177,130,241 こん こん\nutf-16le 你好\nxn--bcher-kva.de bücher.de\ntrue\ntrue");
});

it("streaming codecs preserve split bytes, surrogates and padding", () => {
  assert.equal(printed("codecs"), "你😀好\n61626364\nYWJjZA==");
});

it("framing across empty chunks, CRLF, bare CR and incomplete final events", () => {
  assert.equal(printed("framing"), 'a\nb\nc\n{"n":42}\ntrue\na add "1\\n2"\na message ""');
});

it("CLI values, terminal styling, display width and inspection agree with Node", () => {
  const result = parseArgs(cliConfig);
  assert.equal(printed("cli"), [
    JSON.stringify(result.values) + " " + JSON.stringify(result.positionals),
    styleText(["bold", "red"], "x", { validateStream: false }),
    execFileSync(process.execPath, ["--expose-internals", "-p", 'require("internal/util/inspect").getStringWidth("a界😀é")'], {encoding:"utf8"}).trim(), inspect({ x: [1, "hi"] }), "true false", "true",
  ].join("\n"));
});

it("suite hooks, async tests, bench and assertion failure exit", t => {
  const bin = build(t, `
    import { describe, before, after, beforeEach, afterEach, it, bench, assert, mock } from "lith:test";
    describe("root", () => {
      describe("suite", () => {
        before(() => console.log("before"));
        beforeEach(() => console.log("start"));
        it("async", async () => {
          const f = mock((a: number) => a + 1);
          assert(f(await Promise.resolve(1)) === 2);
          assert(f.calls.length === 1);
        });
        afterEach(() => console.log("end"));
        after(() => console.log("after"));
      });
      bench("noop", () => {});
    });
  `);
  assert.match(output(bin), /^before\nstart\nend\nok async\nafter\nnoop [0-9.e+-]+ ns\/op\nok noop$/);
  const bad = spawnSync(build(t, 'import {test,assert} from "lith:test"; test("bad",()=>assert(false,"failed assertion"));'), {encoding:"utf8"});
  assert.ok(bad.status > 0);
  assert.match(bad.stderr, /failed assertion/);
});

it("release hello excludes Temporal and encoding symbols present in a live build", t => {
  const hello = build(t, 'console.log("hello");', true);
  const used = build(t, 'import {encode} from "lith:encoding"; console.log(Temporal.Instant.fromEpochNanoseconds(1n).toString(), encode("你","gb18030").length);', true);
  assert.equal(output(hello), "hello");
  assert.equal(output(used), "1970-01-01T00:00:00.000000001Z 2");
  const symbols = bin => execFileSync("nm", ["-C", bin], {encoding:"utf8", maxBuffer: 32 << 20});
  const small = symbols(hello), large = symbols(used);
  console.log("release bytes", statSync(hello).size, statSync(used).size);
  const toString = name => sym.fn(`std:src/time/temporal.ts#${name}.toString`);
  // A function and not a type number: code has the number itself, so nothing refers to its symbol and the linker of macOS drops that
  for (const name of ["encoding_rs", toString("Instant")]) {
    assert.ok(large.includes(name), "positive control missing " + name);
    assert.ok(!small.includes(name), "hello retained " + name);
  }
  for (const name of ["Duration", "PlainDate", "PlainTime", "PlainDateTime", "PlainYearMonth", "PlainMonthDay", "ZonedDateTime", "Now"]) {
    assert.ok(!small.includes(sym.tyid("std:src/time/temporal.ts#" + name)) && !small.includes(toString(name)), name);
  }
  assert.ok(statSync(hello).size < statSync(used).size);
});

it("calendar eras, leap month codes and calendar shifts agree with Node", () => {
  assert.equal(cases.run("calendars"), cases.node("calendars"));
});

it("wall time disambiguation and DST day lengths agree with Node", () => {
  assert.equal(cases.run("wall-time"), cases.node("wall-time"));
});

it("root hooks order top-level tests and nested suites", t => {
  const bin = build(t, `
    import {before,after,beforeEach,afterEach,test,describe} from "lith:test";
    before(() => console.log("setup"));
    test("first", async () => { await Promise.resolve(); console.log("one"); });
    describe("group", () => test("second", () => console.log("two")));
    beforeEach(() => console.log("start"));
    afterEach(() => console.log("end"));
    after(() => console.log("finish"));
  `);
  assert.equal(output(bin), "setup\nstart\none\nend\nok first\nstart\ntwo\nend\nok second\nfinish");
});

it("negative option tokens, emoji and CLI output edges agree with Node", () => {
  const args = parseArgs(edgeConfig);
  const widths = execFileSync(process.execPath, ["--expose-internals","-e",
    `for (const s of ${JSON.stringify(wideInput)}) console.log(require("internal/util/inspect").getStringWidth(s))`], {encoding:"utf8"});
  assert.equal(printed("cli-edges"), [JSON.stringify(args.values) + " " + JSON.stringify(args.tokens), widths.trim(),
    styleText(["bgRedBright","underline"],"hi",{validateStream:false}),inspect({n:{x:123}},{depth:0})].join("\n"));
});

it("nanosecond balances, negative ties and midnight carry agree with Node", () => {
  assert.equal(cases.run("durations"), cases.node("durations"));
});

it("partial dates and zoned conversions agree with Node", () => {
  assert.equal(cases.run("partial-dates"), cases.node("partial-dates"));
});
