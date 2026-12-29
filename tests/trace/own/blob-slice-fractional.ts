// Blob.slice(start, end) takes [Clamp] long long (File API / WebIDL §3.2.4.6): NaN is 0, +-Infinity clamp, and a fraction is rounded to
// the nearest integer with ties to the EVEN integer (1.5 -> 2, 2.5 -> 2, -1.5 -> -2), not truncated (the spec asks for
// ToIntegerOrInfinity; Node 26.12.1 and the File API both say [Clamp], which is what this fixture pins).
const blob = new Blob(["0123456789"]);
const cases: [number | undefined, number | undefined][] = [
  [1.9, undefined], [-1.9, undefined], [1.5, 3.5], [0.5, 2.5], [2.5, 4.5], [-0.5, undefined], [undefined, -1.9],
  [1.2, 3.7], [NaN, 4], [0, Infinity], [-Infinity, 3], [1e30, undefined], [-1e30, 3], [0.5, 1.5], [-2.5, -0.5], [-1.5, undefined],
];
async function main(): Promise<void> {
  for (const [start, end] of cases) {
    const slice = blob.slice(start, end);
    console.log(String(start), String(end), slice.size, JSON.stringify(await slice.text()));
  }
  const chained = blob.slice(1.5).slice(-5.5, 6.5);
  console.log(chained.size, JSON.stringify(await chained.text()));
}
main();
