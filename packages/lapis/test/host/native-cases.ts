// Several cases in one compiled program, one process per case: `<exe>` prints the case names (a JSON array), `<exe> <name>` runs that
// case and prints `passed <name>`. native-suite.mjs is the Node side.
import { argv } from 'lith:process';

export type Cases = Record<string, () => void | Promise<void>>;

export async function runCases(cases: Cases): Promise<void> {
  const name = argv[2];
  if (name === undefined) { console.log(JSON.stringify(Object.keys(cases))); return; }
  const run = cases[name];
  if (run === undefined) throw new Error('unknown case ' + name);
  await run();
  console.log('passed ' + name);
}
