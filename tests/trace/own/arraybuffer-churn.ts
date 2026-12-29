// Repeatedly creates and drops large ArrayBuffers in one turn (over 4 GiB in total, only one live at a time): the large bytes are on the C heap, invisible to the GC heap,
// so collection must be triggered by external memory pressure when new storage is created (packages/std/native/byte-storage.ts). Kept views stay unchanged.
const kept = new Uint8Array(16);
kept[3] = 42;
let check = 0;
for (let i = 0; i < 5000; i++) {
  const a = new Uint8Array(1048576);
  a[i % 1048576] = 1;
  check += a[i % 1048576]! + a.length % 7;
}
console.log("churn", check, kept[3]);
