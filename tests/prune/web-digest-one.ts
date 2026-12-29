async function main(): Promise<void> {
  const out = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("abc")));
  console.log(out.length, out[0]);
}
main();
