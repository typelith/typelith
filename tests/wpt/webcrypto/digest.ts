async function digests(): Promise<void> {
  const short = new Uint8Array([21, 110, 234, 124, 193, 76, 86, 203, 148, 219, 3, 10, 74, 157, 149, 255]);
  for (const algorithm of ["SHA-1", "SHA-256", "SHA-384", "SHA-512"]) {
    for (const data of [new Uint8Array(0), short]) {
      const result = new Uint8Array(await crypto.subtle.digest(algorithm, data));
      console.log(algorithm, data.length, result.join(","));
    }
  }
}
digests();
