// @deviation: #71 — a tuple that has grown or shrunk throws a TypeError as the result of an await
type Pair = [number, number];
const grown: Pair = [1, 2];
grown.push(3);
const shrunk: Pair = [1, 2];
shrunk.pop();
async function attempt(name: string, f: () => Promise<unknown>): Promise<void> {
  try { console.log(name, await f()); } catch (e) { console.log(name, e instanceof TypeError ? "TypeError" : e); }
}
await attempt("unchanged", async () => { const p = await Promise.resolve<Pair>([4, 5]); return p[0] + p[1]; });
await attempt("grown", async () => { const p = await Promise.resolve(grown); return p[0]; });
await attempt("shrunk", async () => { const p = await Promise.resolve(shrunk); return p[0]; });
await attempt("array", async () => { const p: number[] = await Promise.resolve<number[]>(grown); return p.length; });
// without an await in between nothing asks for the length
await attempt("then", () => Promise.resolve(grown).then((p) => p.length as number));
export {};
