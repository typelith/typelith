async function slices(): Promise<void> {
  const b = new Blob(["PASSSTRING"]);
  for (const start of [-6, -12, 4, 12]) {
    console.log(start, JSON.stringify(await b.slice(start).text()), JSON.stringify(await b.slice(0, start).text()));
  }
  console.log(b.slice(7, 4).size, b.slice(0, 4, "Content/TYPE").type);
  const short = new Blob(["abcd"]);
  for (const n of [0.5, 1.5, 2.5, 3.5]) {
    console.log(n, JSON.stringify(await short.slice(n).text()), JSON.stringify(await short.slice(0, n).text()));
  }
}
slices();
