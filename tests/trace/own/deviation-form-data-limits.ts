// @deviation: #55 — A form has at most 10,000 fields, 128 MiB and 16 KiB of headers per part; Node has no such limits.
const attempt = async (name: string, body: BodyInit, type: string): Promise<void> => {
  try {
    const form = await new Response(body, { headers: { "content-type": type } }).formData();
    console.log(name, [...form.keys()].length);
  } catch (e) {
    console.log(name, e instanceof Error ? e.name + ": " + e.message : "?");
  }
};
const URLENCODED = "application/x-www-form-urlencoded";
await attempt("urlencoded 10000", "a=1&".repeat(9999) + "a=1", URLENCODED);
await attempt("urlencoded 10001", "a=1&".repeat(10000) + "a=1", URLENCODED);

const B = "----form-boundary-0123456789abcdef";
const TYPE = "multipart/form-data; boundary=" + B;
const part = (header: string): string => `--${B}\r\nContent-Disposition: form-data; name="a"${header}\r\n\r\nv\r\n`;
await attempt("multipart 10000", part("").repeat(10000) + `--${B}--`, TYPE);
await attempt("multipart 10001", part("").repeat(10001) + `--${B}--`, TYPE);
await attempt("headers", part("\r\nX-Long: " + "x".repeat(16384)) + `--${B}--`, TYPE);

// a stream is stopped at the limit and not read to its end
let sent = 0;
let cancelled = false;
const chunk = new Uint8Array(16777216);
await attempt("endless", new ReadableStream<Uint8Array>({
  pull(c) { sent++; c.enqueue(chunk); },
  cancel() { cancelled = true; },
}), URLENCODED);
console.log(sent <= 12, cancelled);
await attempt("memory", new Uint8Array(134217729), URLENCODED);
