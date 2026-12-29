// Web Crypto byte windows and unrecognized algorithms, also run on Node.
async function main(): Promise<void> {
  const bytes = new Uint8Array([1, 97, 98, 99, 2]).subarray(1, 4);
  for (const name of ["SHA-1", "SHA-256", "SHA-384", "SHA-512"]) {
    const digest = new Uint8Array(await crypto.subtle.digest(name, bytes));
    console.log(name, digest.length, digest[0], digest[digest.length - 1]);
  }
  try { await crypto.subtle.digest("invalid", bytes); }
  catch (e) { console.log((e as Error).name); }
}
main();
