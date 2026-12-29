// A lith:* API that its Node shim cannot express (tools/corpus/reference.mjs): the call prints one
// `UNMAPPED_MARK <module> <api>: <why>` line to stderr and throws. The line survives a program that catches the error, and
// the reference run reports the fixture instead of comparing what Node did with something else.
import { writeSync } from 'node:fs';

export const UNMAPPED_MARK = 'LITH-REFERENCE-UNMAPPED';

export function unmapped(module, api, why) {
  writeSync(2, `${UNMAPPED_MARK} ${module} ${api}: ${why}\n`);
  throw new Error(`${module} ${api} has no Node mapping (${why})`);
}
