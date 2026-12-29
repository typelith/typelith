type Row = { v: number };

async function main() {
  const cases: Row[][] = [[], [{ v: 0 }]];
  for (const rows of cases) {
    try {
      const first: Row | undefined = rows[0];
      try {
        await null;
        console.log(first === undefined ? "none" : "first " + first.v);
      } finally {
        console.log("finally");
      }
    } catch (e) {
      console.log("caught", String(e));
    }
  }
}
main().catch(e => console.log("caught", String(e)));
