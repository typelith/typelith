// @deviation: R17 — platform objects that cannot be serialized throw; Node gives an empty object for some of them
function* numbers(): Generator<number> { yield 1; }
async function* later(): AsyncGenerator<number> { yield 1; }
const values: [string, unknown][] = [
  ["EventTarget", new EventTarget()], ["Event", new Event("a")], ["AbortController", new AbortController()], ["AbortSignal", AbortSignal.abort()],
  ["TextEncoder", new TextEncoder()], ["TextDecoder", new TextDecoder()], ["TextEncoderStream", new TextEncoderStream()],
  ["ReadableStreamDefaultReader", new ReadableStream().getReader()], ["CompressionStream", new CompressionStream("gzip")],
  // These throw in Node too.
  ["ReadableStream", new ReadableStream()], ["Headers", new Headers()], ["URL", new URL("http://a")], ["URLSearchParams", new URLSearchParams()],
  ["Request", new Request("http://a")], ["Response", new Response()], ["FormData", new FormData()], ["WeakRef", new WeakRef({})],
  ["array iterator", [1].values()], ["generator", numbers()], ["async generator", later()],
  ["Intl.NumberFormat", new Intl.NumberFormat("en")], ["Intl.DateTimeFormat", new Intl.DateTimeFormat("en")],
  ["Temporal.PlainDate", Temporal.PlainDate.from("2020-01-01")], ["Temporal.Duration", Temporal.Duration.from("PT1H")],
];
for (const [name, value] of values) {
  try {
    structuredClone([value]);
    console.log(name, "was cloned");
  } catch (e) {
    console.log(name, (e as Error).name, e instanceof DOMException);
  }
}
