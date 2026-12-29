// The dynamic-`this` probes split out of buffer-view.ts (a method taken as a value and called with a non-DataView receiver);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const buffer = new ArrayBuffer(12);
const view = new DataView(buffer, 1, 9);
const get = view.getUint8;
try { console.log(get.call({}, 0)); } catch(e) { console.log((e as Error).name); }
