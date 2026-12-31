// @deviation: #76 — console.log of these objects shows only their class; Node shows their state. for…in does not visit the accessors of a class of the Web.
const streams = [new ReadableStream(), new WritableStream(), new TransformStream(), new CompressionStream("gzip"), new CountQueuingStrategy({ highWaterMark: 1 })];
const others = [new Response("a"), new Request("http://a/"), new Event("e"), new CustomEvent("c"), new TextEncoder(), new TextDecoder(), new ArrayBuffer(1), new DataView(new ArrayBuffer(1))];
for (const o of [...streams, ...others]) console.log(o);
const seen: string[] = [];
for (const k in new URL("http://a/")) seen.push(k);
for (const k in new Headers()) seen.push(k);
console.log(seen.length);
