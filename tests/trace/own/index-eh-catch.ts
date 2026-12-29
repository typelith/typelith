type Row = { v: number };

async function main() {
  const cases: Row[][] = [[], [{ v: 0 }]];
  for (const rows of cases) {
    try {
      throw "probe";
    } catch (e) {
      const first: Row | undefined = rows[0];
      await null;
      console.log(String(e), first === undefined ? "none" : "first " + first.v);
    } finally {
      console.log("finally");
    }
  }
}
main().catch(e => console.log("caught", String(e)));
