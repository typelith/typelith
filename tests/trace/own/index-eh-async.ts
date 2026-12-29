type Row = { v: number };

async function rows<T>(n: number, f: (i: number) => T): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(f(i));
  return out;
}

async function main() {
  for (const n of [0, 1]) {
    try {
      const got = await rows(n, (i): Row => ({ v: i }));
      const first: Row | undefined = got[0];
      if (first !== undefined) {
        console.log("first", first.v);
        continue;
      }
      console.log("none");
    } catch (e) {
      console.log("caught", String(e));
    }
  }
}
main();
