type Row = { v: number };

function* read(cases: Row[][]): Generator<string, void, unknown> {
  for (const rows of cases) {
    try {
      const first: Row | undefined = rows[0];
      yield "pause";
      yield first === undefined ? "none" : "first " + first.v;
    } catch (e) {
      yield "caught " + String(e);
    }
  }
}

async function* readAsync(cases: Row[][]): AsyncGenerator<string, void, unknown> {
  for (const rows of cases) {
    try {
      const first: Row | undefined = rows[0];
      await null;
      yield "pause";
      yield first === undefined ? "none" : "first " + first.v;
    } catch (e) {
      yield "caught " + String(e);
    }
  }
}

async function main() {
  const cases: Row[][] = [[], [{ v: 0 }]];
  for (const item of read(cases)) console.log("gen", item);
  for await (const item of readAsync(cases)) console.log("async", item);
}
main();
