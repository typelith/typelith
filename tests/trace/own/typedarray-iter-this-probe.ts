// The dynamic-`this` probes split out of typedarray-iter.ts (methods taken as values, compared for identity and called with foreign or non-iterator receivers);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const buffer = new ArrayBuffer(5);
const u = new Uint8Array(buffer, 1, 3);
const s = new Int8Array(buffer, 1, 3);
u[0] = 127; u[1] = 255; u[2] = 128;
const it = s.values();
const borrowedU = u.values;
const borrowedS = s.values;
console.log(borrowedU === borrowedS, u.values === u[Symbol.iterator]);
console.log(borrowedU.call(s).next(), borrowedS.call(u).next());
const next = it.next;
try { next.call({}); } catch(e) { console.log((e as Error).name); }
const empty = new Uint8Array(0).values();
let seenNext = '';
function nextArgument(): unknown { seenNext += 'expression '; return 1; }
try { next.call({}, nextArgument()); } catch(e) { console.log((e as Error).name, seenNext); }
const identity = empty[Symbol.iterator];
console.log(identity.call(0) as unknown);
