type Row = { v: number };

function read(rows: Row[]): void {
  for (const _ of [1]) {
    try {
      const p: Row | undefined = rows[0];
      console.log("!", p!.v);
    } catch (e) { console.log("!", e instanceof TypeError); }
    try {
      const p: Row | undefined = rows[0];
      console.log("as", (p as Row).v);
    } catch (e) { console.log("as", e instanceof TypeError); }
  }
}

async function main() {
  const cases: Row[][] = [[], [{ v: 7 }]];
  for (const rows of cases) {
    read(rows);
    try {
      const p: Row | undefined = rows[0];
      await null;
      console.log("async !", p!.v);
    } catch (e) { console.log("async !", e instanceof TypeError); }
    try {
      const p: Row | undefined = rows[0];
      await null;
      console.log("async as", (p as Row).v);
    } catch (e) { console.log("async as", e instanceof TypeError); }
  }
}
main();
