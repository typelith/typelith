function delay(ms: number): Promise<number> {
  return new Promise<number>((resolve) => setTimeout(() => resolve(ms), ms));
}
async function twice(ms: number): Promise<number> {
  const a = await delay(ms);
  const b = await delay(ms);
  return a + b;
}
const later = async (): Promise<string> => `got ${await twice(1)}`;
later().then((s) => console.log(s));
