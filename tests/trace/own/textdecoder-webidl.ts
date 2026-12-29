// @deviation: R1 — TextDecoder follows WebIDL single dictionary GET and input-before-options validation; Node26 repeats constructor GETs and reads stream before input validation.
// Spec: https://webidl.spec.whatwg.org/#es-dictionary and #es-operations
// Node26 probe: fatal,ignoreBOM,ignoreBOM,fatal; invalid input still GETs stream.
let seen = "";
class DecoderOptions {
  get fatal(): boolean { seen += "fatal,"; return false; }
  get ignoreBOM(): boolean { seen += "bom,"; return true; }
}
const decoder = new TextDecoder("utf8", new DecoderOptions());
console.log(seen, decoder.fatal, decoder.ignoreBOM);
class StreamOptions {
  get stream(): boolean { seen += "stream,"; return true; }
}
seen = "";
try { decoder.decode({} as unknown as Uint8Array, new StreamOptions()); } catch (error) { console.log("invalid", seen); }
seen = "";
const target = new Uint8Array([226]);
class MutatingOptions {
  get stream(): boolean { seen += "stream,"; target[0] = 194; return true; }
}
console.log(decoder.decode(target, new MutatingOptions()), seen);
target[0] = 65;
console.log(decoder.decode(new Uint8Array([162])));

seen = "";
try { new TextDecoder("unsupported", new DecoderOptions()); } catch (error) { console.log("label", seen); }
