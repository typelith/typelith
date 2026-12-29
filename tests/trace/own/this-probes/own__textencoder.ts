// The dynamic-`this` probes split out of textencoder.ts (encodeInto taken as a value and called with a non-encoder receiver);
const encoder = new TextEncoder();
const into = encoder.encodeInto as unknown as (this: unknown, source: unknown, target: unknown) => unknown;
try { into.call({}, "x", new Uint8Array(1)); } catch (error) { console.log("receiver error"); }
export {};
