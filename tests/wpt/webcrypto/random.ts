for (const n of [0, 65536, 65537]) {
  const bytes = new Uint8Array(n);
  try { console.log(n, crypto.getRandomValues(bytes) === bytes); }
  catch (e) { console.log(n, (e as DOMException).name); }
}
try { console.log(crypto.getRandomValues(new Uint32Array(16385)).length); }
catch (e) { console.log((e as DOMException).name); }
// Own/web-crypto-random/float32 checks the direct call's TSS1024.
// Exercise the Web IDL runtime check through a widened call, as in own/web-crypto-random-typemismatch.
try { console.log((crypto.getRandomValues as <T>(view: T) => T)(new Float32Array(6)).length); }
catch (e) { console.log((e as DOMException).name); }
