const u = new Uint8Array([0,127,128,255]), s = new Int8Array(u.buffer,1,3);
const unsigned = u.toReversed();
const signed = s.toReversed();
console.log(unsigned instanceof Uint8Array, signed instanceof Int8Array, unsigned.join(), signed.join());
console.log(unsigned.buffer !== u.buffer, signed.buffer !== s.buffer, unsigned.byteOffset, signed.byteOffset, unsigned.byteLength, signed.byteLength);
if (unsigned instanceof Uint8Array) {
 console.log('unsigned branch', unsigned[0], unsigned.at(-1), unsigned.find(v => v > 127));
}
if (signed instanceof Int8Array) {
 console.log('signed branch', signed[0], signed.at(0), signed.reduce((acc,v) => acc + v,0));
}
const fromSigned = s.toReversed(), fromUnsigned = u.toReversed();
console.log(fromSigned instanceof Int8Array, fromSigned instanceof Uint8Array, fromSigned.join());
console.log(fromUnsigned instanceof Uint8Array, fromUnsigned instanceof Int8Array, fromUnsigned.join());
u[3] = 42; s[0] = 43;
console.log(unsigned.join(), signed.join(), fromSigned.join(), u.join());
unsigned[0] = 9; signed[0] = 10;
console.log(u.join(), s.join(), unsigned.join(), signed.join());
const empty = new Uint8Array(0), emptyOut = empty.toReversed();
console.log(emptyOut !== empty, emptyOut.buffer !== empty.buffer, emptyOut.length, emptyOut.byteOffset);
const one = new Int8Array([255]);
console.log(one.toReversed().join(), one.join());
