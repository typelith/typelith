import { emitDevUnits } from '../../src/driver/pipeline.ts';

/** The symbols that the root unit of a development program offers to patches, in the order of its table. */
export const offeredSymbols = root => [...root.llText.matchAll(/lith_hot_name\.\d+" = private constant \[\d+ x i8\] c"([^"\n]+)"/g)].map(m => m[1]);

/**
 * Whether the program built from `fe` for hot reload defines a symbol: what `HotConnection.has` answers once the running process has sent its table.
 * The program is emitted at the first question.
 */
export function runningImage(fe, manifest) {
  let names;
  return symbol => (names ??= new Set(offeredSymbols(emitDevUnits(fe, manifest).find(u => u.name === 'prog_root')))).has(symbol);
}
