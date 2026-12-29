// On-demand standard library differential probes. No gate imports this entry.
import { readFileSync } from "node:fs";
import { launch, options } from "./dfz/launch.mjs";

function program(source) {
  return { sequence: [{ "main.ts": source }] };
}

function serde(seed) {
  const text = "v" + seed + "界";
  const source = [`import { json, json5, cbor, toml, yaml, dotenv, decode, encode, safeDecode, SerdeError } from "lith:serde";
interface Row { label: string; data: number[] }
interface Packet { row: Row }
interface Env { LABEL: string }
const packet: Packet = { row: { label: "${text}", data: [0, ${seed}, -1] } };`];
  const oracle = new Map();
  for (const format of ["json", "json5", "cbor", "toml", "yaml", "dotenv"]) {
    const env = format === "dotenv";
    const type = env ? "Env" : "Packet";
    const input = env ? JSON.stringify("LABEL=" + text) : format === "yaml"
      ? JSON.stringify(`row:\n  label: ${text}\n  data: [0, ${seed}, -1]\n`) : `encode<Packet>(${format}, packet)`;
    const bad = format === "cbor" ? "new Uint8Array([255])" : env ? '"OTHER=1"' : '"["';
    source.push(`{
  const result = decode<${type}>(${format}, ${input});
  const bad = safeDecode<${type}>(${format}, ${bad});
  console.log("${format}", ${env ? "result.LABEL" : 'result.row.label, result.row.data.join(",")'}, !bad.ok && bad.error instanceof SerdeError);
}`);
    oracle.set(`  console.log("${format}",`, `console.log("${format}", "${text}", ${env ? "" : `[0, ${seed}, -1].join(","), `}true);`);
  }
  // A reduced probe must also drop the corresponding reference observation.
  return { sequence: [{ "main.ts": source.join("\n") }], node: files => ({
    "main.ts": [...oracle].filter(([call]) => files["main.ts"].includes(call)).map(([, line]) => line).join("\n"),
  }) };
}

function temporal(seed) {
  const zone = ["America/Los_Angeles", "Australia/Lord_Howe", "Europe/Paris"][seed % 3];
  const calendar = ["iso8601", "buddhist", "japanese", "hebrew", "persian"][seed % 5];
  const locale = ["en-US", "fr-FR", "ja-JP"][Math.floor(seed / 3) % 3];
  return program(`const base = Temporal.Instant.from("${["2024-03-10T10:00Z", "2024-04-06T15:00Z", "2024-03-31T01:00Z"][seed % 3]}");
const z = new Temporal.ZonedDateTime(base.epochNanoseconds + ${seed % 7 - 3}n, "${zone}", "${calendar}");
console.log(z.toString(), z.add({ days: ${seed % 8 + 1} }).toString());
console.log(z.round({ smallestUnit: "minute", roundingMode: "${seed % 2 ? "floor" : "halfExpand"}" }).toString());
const fmt = new Intl.DateTimeFormat("${locale}", { timeZone: "${zone}", calendar: "${calendar}", dateStyle: "long" });
console.log(fmt.format(z.epochMilliseconds));`);
}

function streams(seed) {
  return program(`async function run(): Promise<void> {
  const format = "${["gzip", "deflate", "deflate-raw", "brotli"][seed % 4]}";
  const enc = new CompressionStream(format);
  const response = new Response(enc.readable.pipeThrough(new DecompressionStream(format)));
  const result = response.text();
  const writer = enc.writable.getWriter();
  const bytes = new TextEncoder().encode("a".repeat(${seed % 2 ? 65534 : seed % 10}) + "界🦦");
  const cut = bytes.length - ${1 + seed % 6};
  await writer.write(bytes.subarray(0, cut));
  await new Promise<void>(resolve => setTimeout(() => resolve(), ${seed % 3}));
  await writer.write(bytes.subarray(cut));
  await writer.close();
  const text = await result;
  console.log(text.length, text.slice(-3), text === new TextDecoder().decode(bytes));
  const src = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(bytes.subarray(0, cut)); },
    cancel(reason) { console.log("cancel", String(reason)); },
  });
  const reader = src.getReader();
  console.log((await reader.read()).value!.length);
  await reader.cancel("stop${seed}");
}
run();`);
}

function cli(seed) {
  const source = `import { isDeepStrictEqual, inspect, parseArgs } from "lith:cli";
function box(n: number): Map<string, unknown> {
  const m = new Map<string, unknown>();
  const data = new Uint8Array([1, n, 3]);
  m.set("view", data.subarray(1));
  m.set("bytes", new DataView(data.buffer, 1, 1));
  m.set("error", new Error("cause", { cause: { n } }));
  m.set("numbers", new Set([NaN, -0, n]));
  m.set("self", m);
  return m;
}
const x = box(${seed});
console.log(isDeepStrictEqual(x, box(${seed})), isDeepStrictEqual(x, box(${seed + 1})));
console.log(inspect([NaN, -0, ${seed}]));
const parsed = parseArgs({ args: ["--label=v${seed}"], options: { label: { type: "string" } } });
console.log(JSON.stringify(parsed.values));`;
  return { sequence: [{ "main.ts": source }], node: files => ({ "main.ts": files["main.ts"].replace("lith:cli", "node:util") }) };
}

function regex(seed, last = seed) {
  // Share one compilation across a bounded chunk. Preserve the exact range in replay.json.
  const end = Math.min(seed + 999, last);
  const gen = readFileSync(new URL("./regex-dfz/gen.ts", import.meta.url), "utf8");
  return { end, sequence: [{ "main.ts": gen }], env: { RX_FROM: String(seed), RX_TO: String(end + 1) },
    node: files => ({ "main.ts": files["main.ts"].replace("lith:process", "node:process") }) };
}

export const domains = new Map([["serde", serde], ["temporal-intl", temporal], ["streams-codecs", streams], ["cli", cli], ["regex", regex]]);
if (import.meta.main) {
  const opts = options({ domain: { type: "string" } });
  if (!domains.has(opts.domain)) throw Error("expected --domain " + [...domains.keys()].join("|"));
  await launch(opts, domains.get(opts.domain));
}
