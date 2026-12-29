// The dynamic-`this` probes split out of typedarray-to-reversed.ts (methods taken as values and called with foreign or overriding receivers);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const u = new Uint8Array([0,127,128,255]), s = new Int8Array(u.buffer,1,3);
const borrowedU = u.toReversed, borrowedS = s.toReversed;
const fromSigned = borrowedU.call(s), fromUnsigned = borrowedS.call(u);
console.log(fromSigned instanceof Int8Array, fromSigned instanceof Uint8Array, fromSigned.join());
console.log(fromUnsigned instanceof Uint8Array, fromUnsigned instanceof Int8Array, fromUnsigned.join());
const sentinel = {};
class Poison extends Int8Array {
 override get length():number { throw sentinel; }
 override get buffer():ArrayBuffer { throw sentinel; }
 override reverse():Uint8Array|Int8Array { throw sentinel; }
 override slice():Uint8Array|Int8Array { throw sentinel; }
 override toReversed():Uint8Array|Int8Array { throw sentinel; }
}
const poison = new Poison([255,128,1]);
const out = borrowedU.call(poison);
console.log(out instanceof Int8Array, out instanceof Poison, out.join(), out.length, out.byteOffset);
