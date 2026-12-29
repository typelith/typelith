const encoder = new TextEncoder();
console.log(encoder.encoding, encoder.encode().length, encoder.encode(undefined).length);
const samples = ["", "ascii\0", "é漢😀", "\ud800", "\udc00", "\ud800x\udc00", "\ud800\ud800\udc00"];
for (const source of samples) {
  const encoded = encoder.encode(source);
  let dump = "";
  for (let i = 0; i < encoded.length; i++) dump += "," + encoded[i];
  console.log(encoded.length, dump);
  for (let n = 0; n < 9; n++) {
    const backing = new ArrayBuffer(n + 4);
    const view = new Uint8Array(backing, 2, n);
    view.fill(99);
    const result = encoder.encodeInto(source, view);
    let bytes = "";
    for (let i = 0; i < view.length; i++) bytes += "," + view[i];
    console.log(n, result.read, result.written, bytes, new DataView(backing).getUint8(n + 2));
  }
}
class StringNumber { toString(): number { return 7; } }
class StringFallback { toString(): object { return {}; } valueOf(): boolean { return false; } }
for (const value of [new StringNumber(), new StringFallback(), null, true]) {
  const encoded = encoder.encode(value);
  console.log(encoded.length, encoded[0]);
}
class PoisonEncoder extends TextEncoder {}
class PoisonBytes extends Uint8Array { override get length(): number { throw new Error("poison"); } }
const backing = new ArrayBuffer(8);
const poison = new PoisonBytes(backing, 2, 4);
console.log(new PoisonEncoder().encodeInto("😀x", poison).written, new DataView(backing).getUint8(2));

class ReturnNull { toString(): null { return null; } }
class ReturnUndefined { toString(): undefined { return undefined; } }
class ReturnObject { toString(): object { return {}; } valueOf(): object { return {}; } }
class ThrowString { toString(): string { console.log("string throw"); throw new Error("sentinel"); } }
for (const value of [new ReturnNull(), new ReturnUndefined(), new ReturnObject(), new ThrowString()]) {
  try { const output = encoder.encode(value); console.log("converted", output.length, output[0]); }
  catch (error) { console.log("conversion error"); }
}
for (const source of [undefined, null, 7, new ThrowString()]) {
  try { encoder.encodeInto(source as unknown as string, new Uint8Array(8)); console.log("unexpected"); }
  catch (error) { console.log("source error"); }
}
for (const target of [new Int8Array(4), new DataView(backing), {}, null]) {
  try { encoder.encodeInto("x", target as unknown as Uint8Array); console.log("unexpected"); }
  catch (error) { console.log("target error"); }
}

for (const value of [[new StringNumber(), [new StringNumber(), null], undefined], new Uint8Array([1, 128, 255]), new Int8Array([1, 128, 255])]) {
  const output = encoder.encode(value);
  let dump = "";
  for (let i = 0; i < output.length; i++) dump += "," + output[i];
  console.log("default", output.length, dump);
}

const recursive: unknown[] = [1];
const indirect: unknown[] = [2, recursive];
recursive.push(recursive, indirect);
const recursiveOutput = encoder.encode([recursive, recursive]);
let recursiveDump = "";
for (let i = 0; i < recursiveOutput.length; i++) recursiveDump += "," + recursiveOutput[i];
console.log("recursive", recursiveDump);
