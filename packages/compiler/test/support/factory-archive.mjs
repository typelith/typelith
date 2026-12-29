// The factory `liblith.a` a test links against. A missing archive is a test FAILURE (never a skip): the gate builds it first
// (the `liblith` step of `tools/gates.mjs --full`), and a test never forges a stand-in archive or object.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refuseStale } from '../../../../tools/build/archive-check.mjs';
import { plainArchive } from '../../../host-node/src/checkout-archive.mjs';
import { rustTriple } from '../../src/driver/project/prefix.ts';

const LITH = fileURLToPath(new URL('../../../../', import.meta.url));

export function factoryArchiveCandidates(env = process.env) {
  const triple = rustTriple(process.platform, process.arch);
  return [
    env.LITH_LIBLITH_A,
    env.LITH_HOME ? join(env.LITH_HOME, 'lib/lith', triple, 'liblith.a') : undefined,
    plainArchive(LITH, triple, env),
    resolve(LITH, 'out/toolchain', triple, 'lib/lith', triple, 'liblith.a'),
  ].filter((c) => c !== undefined && c !== '');
}

/** Path of the real factory archive; throws (test failure) when none of the candidates exists. */
export function factoryArchive(env = process.env) {
  if (env === process.env) refuseStale();
  const candidates = factoryArchiveCandidates(env);
  const found = candidates.find((c) => existsSync(c));
  if (found === undefined) throw new Error(`factory liblith.a is not built; looked at:\n  ${candidates.join('\n  ')}\nbuild it first (the liblith step of tools/gates.mjs --full) - tests never skip or forge an archive`);
  return found;
}
