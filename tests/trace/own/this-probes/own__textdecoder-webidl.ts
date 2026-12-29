// The dynamic-`this` probes split out of textdecoder-webidl.ts (decode taken as a value and called with a non-decoder receiver);
let seen = "";
class DecoderOptions {
  get fatal(): boolean { seen += "fatal,"; return false; }
  get ignoreBOM(): boolean { seen += "bom,"; return true; }
}
const decoder = new TextDecoder("utf8", new DecoderOptions());
class StreamOptions {
  get stream(): boolean { seen += "stream,"; return true; }
}
const decode = decoder.decode as unknown as (this: unknown, input: unknown, options: unknown) => string;
seen = "";
try { decode.call({}, undefined, new StreamOptions()); } catch (error) { console.log("receiver", seen); }
export {};
