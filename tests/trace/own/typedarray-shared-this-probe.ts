// The dynamic-`this` probes split out of typedarray-shared.ts (methods taken as values and called with foreign or non-typed-array receivers);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const buffer = new ArrayBuffer(5);
const unsigned = new Uint8Array(buffer);
const signed = new Int8Array(buffer);
unsigned[1] = 255;
const fromUnsigned = unsigned.subarray;
const fromSigned = signed.subarray;
try {
  const a = fromUnsigned.call(signed, 1, 3);
  console.log(a.length, a.byteOffset, a.buffer === buffer, a[0]);
} catch(e) { console.log((e as Error).name); }
try {
  const b = fromSigned.call(unsigned, 1, 3);
  console.log(b.length, b.byteOffset, b.buffer === buffer, b[0]);
} catch(e) { console.log((e as Error).name); }
let seen = '';
class BeginShared { valueOf(): number { seen += 'converted'; return 0; } }
function beginShared(): unknown { seen += 'expression '; return new BeginShared(); }
try { fromUnsigned.call({}, beginShared()); }
catch(e) { console.log((e as Error).name, seen); }
