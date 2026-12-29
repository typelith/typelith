// Editor and package-check declarations use the same archive manifest as the v2 driver.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { archiveManifest } from '../compiler/src/driver/toolchain/archive.ts';
import { appDeclarations, appModulesOf } from '../compiler/src/driver/project/app-modules.ts';
import { rustTriple } from '../compiler/src/driver/project/prefix.ts';

export function generateAppTypes(archive = process.env.LITH_LAPIS_ARCHIVE,
  file = fileURLToPath(new URL('types/generated/app-lapis.d.ts', import.meta.url))) {
  const lith = fileURLToPath(new URL('../../', import.meta.url));
  const triple = rustTriple(process.platform, process.arch);
  const prefix = process.env.LITH_HOME ?? resolve(lith, 'out/toolchain', triple);
  archive ??= resolve(prefix, 'lib/lith', triple, 'shards/lapis-core-hot.a');
  const rows = archiveManifest(readFileSync(archive), archive);
  const app = appModulesOf(rows).find(mod => mod.specifier === 'lith:native:lapis');
  if (!app) throw new Error(`${archive}: no lith:native:lapis manifest`);
  const text = appDeclarations(app);
  mkdirSync(dirname(file), { recursive: true });
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeFileSync(file, text);
  return file;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) generateAppTypes(process.argv[2]);
