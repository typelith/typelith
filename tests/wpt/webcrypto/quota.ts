// Keep integer-array byte limits runnable without the Float32Array probe.
for (const n of [0, 65536, 65537]) {
  const bytes = new Uint8Array(n);
  try { console.log(n, crypto.getRandomValues(bytes) === bytes); }
  catch (e) { console.log(n, (e as DOMException).name); }
}
for (const n of [16384, 16385]) {
  try { console.log(n, crypto.getRandomValues(new Uint32Array(n)).length); }
  catch (e) { console.log(n, (e as DOMException).name); }
}
