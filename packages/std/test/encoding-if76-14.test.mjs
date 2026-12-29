// SSE retry reset, and domainToUnicode per label, Base64 stream errors / complexity.
// Expectations come from the Node running this test (url.domainToUnicode, Uint8Array.fromBase64, Buffer), not from lith.
import { it } from "node:test";
import assert from "node:assert/strict";
import { domainToUnicode } from "node:url";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";

const hosts = ["xn--", "xn--bcher-kva.xn--", "bücher.xn--", "xn--bcher-kva.de", "XN--BCHER-KVA.DE", "xn--a.xn--bcher-kva",
  "a.xn--zzzz-.b", "xn---", "xn--ls8h", "xn--999999999999", "a..b", "xn--bcher-kva.", "example.com", "xn--a-ecp.ru",
  "xn--pokxncvks.xn--", "mixed.xn--ls8h.xn--abc-.com", "", "xä.xn--", "a_b.xn--bcher-kva"];
const b64Cases = ["Zg=A", "Zg==", "Zm8=", "Zm9v", "Zm9vYg", "Zg", "Z", "Zm9v=", "=Zm9", "Zm9v YmFy", "Zg=", "Zm9vYg==Zg==", "@@@@", "Zm9vYmFy!"];

// One dev binary, a process per test.
const cases = caseBinary({
  "idna": `
    import { domainToUnicode } from "lith:encoding";
    export function run() {
      for (const h of ${JSON.stringify(hosts)}) console.log(JSON.stringify(domainToUnicode(h)));
    }
  `,
  "base64-errors": `
    import { Base64DecoderStream } from "lith:encoding";
    export function run() {
      const hex = (b: Uint8Array) => Array.from(b, (x) => (x < 16 ? "0" : "") + x.toString(16)).join("");
      async function one(s: string): Promise<string> {
        try {
          const r = new ReadableStream<string>({ start(c) { c.enqueue(s); c.close(); } }).pipeThrough(new Base64DecoderStream());
          let out = "";
          for await (const p of r) out += hex(p);
          return "ok:" + out;
        } catch (e) { return (e as Error).name; }
      }
      async function main() { for (const s of ${JSON.stringify(b64Cases)}) console.log(await one(s)); }
      main();
    }
  `,
  "base64-chunks": `
    import { Base64EncoderStream } from "lith:encoding";
    export function run() {
      async function enc(sizes: number[]): Promise<string> {
        const r = new ReadableStream<Uint8Array>({ start(c) {
          let n = 0;
          for (const s of sizes) { const u = new Uint8Array(s); for (let i = 0; i < s; i++) u[i] = (n++ * 37 + 11) & 255; c.enqueue(u); }
          c.close();
        } }).pipeThrough(new Base64EncoderStream());
        let out = "";
        for await (const p of r) out += p;
        return out;
      }
      async function main() {
        for (const sizes of [[], [0], [1], [2], [3], [1, 1, 1], [2, 2], [5, 0, 4, 1], [7, 8, 9]]) console.log(await enc(sizes));
        const t0 = Date.now();
        const big = await enc([1 << 20]);
        const t1 = Date.now();
        console.log("1MB", big.length, (t1 - t0) < 5000);
      }
      main();
    }
  `,
  "sse-retry": `
    import { ServerSentEventStream } from "lith:encoding";
    export function run() {
      async function main() {
        const r = new ReadableStream<string>({ start(c) { c.enqueue("retry: 5000\\ndata: a\\n\\ndata: b\\n\\nretry: 7\\ndata: c\\n\\ndata: d\\n\\n"); c.close(); } })
          .pipeThrough(new ServerSentEventStream());
        for await (const e of r) console.log(e.data, e.retry === undefined ? "-" : e.retry);
      }
      main();
    }
  `,
  "sse-empty": `
    import { ServerSentEventStream } from "lith:encoding";
    export function run() {
      async function main() {
        // A frame with only "retry:" dispatches nothing (WHATWG HTML 9.2: empty data buffer), but the reconnection time it set stays
        // in force; the event it belongs to is the next one actually dispatched. Its "event:" name is dropped with the empty frame.
        const r = new ReadableStream<string>({ start(c) {
          c.enqueue("retry: 5000\\n\\nevent: lost\\n\\nretry: 9\\nretry: 11\\n\\ndata: a\\n\\ndata: b\\n\\n:only a comment\\n\\nretry: 3\\n\\n");
          c.enqueue("retry: 4\\nid: 7\\n\\n");
          c.close();
        } }).pipeThrough(new ServerSentEventStream());
        for await (const e of r) console.log(e.event, e.data, e.id, e.retry === undefined ? "-" : e.retry);
      }
      main();
    }
  `,
});
const output = name => cases.run(name).trimEnd();

it("domainToUnicode converts per label and keeps invalid xn-- labels", () => {
  assert.equal(output("idna"), hosts.map((h) => JSON.stringify(domainToUnicode(h))).join("\n"));
});

function refDecode(s) {
  try { return "ok:" + Buffer.from(Uint8Array.fromBase64(s)).toString("hex"); } catch (e) { return e.name; }
}
it("Base64DecoderStream errors are SyntaxError", () => {
  assert.equal(output("base64-errors"), b64Cases.map(refDecode).join("\n"));
});

it("Base64EncoderStream matches Buffer for odd chunking and is linear time", () => {
  const mk = (sizes) => { let n = 0; const a = []; for (const s of sizes) for (let i = 0; i < s; i++) a.push((n++ * 37 + 11) & 255); return Buffer.from(a).toString("base64"); };
  const lines = [[], [0], [1], [2], [3], [1, 1, 1], [2, 2], [5, 0, 4, 1], [7, 8, 9]].map(mk);
  lines.push("1MB " + Math.ceil((1 << 20) / 3) * 4 + " true");
  assert.equal(output("base64-chunks"), lines.join("\n"));
});

it("ServerSentEventStream does not carry retry into later events", () => {
  assert.equal(output("sse-retry"), "a 5000\nb -\nc 7\nd -");
});

it("ServerSentEventStream keeps the retry of a data-less frame for the next dispatched event", () => {
  assert.equal(output("sse-empty"), "message a  11\nmessage b  -");
});
