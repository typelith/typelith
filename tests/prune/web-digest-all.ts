async function main(): Promise<void> {
  for (const name of ["SHA-1", "SHA-256", "SHA-384", "SHA-512"]) {
    const out = new Uint8Array(await crypto.subtle.digest(name, new TextEncoder().encode("abc")));
    console.log(name, out.length, out[0]);
  }
}
main();
