import { mkdirSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

const here = import.meta.dirname;
export const project = join(here, 'native');
mkdirSync(join(project,'node_modules/@lapisui'), {recursive:true});
for (const [name, path] of Object.entries({'@lapisui/kit':'..',"@lapisui/core":'../../lapis','@lapisui/compiler':'../../lapis-compiler'})) {
  const target = join(project,'node_modules',name);
  try { symlinkSync(resolve(here,path),target,'dir'); } catch (error) { if (error.code !== 'EEXIST') throw error; } // two test files start at once
}

/** The height of a control of the usual size on the system that runs the test: `control-md` of theme.ts, which ui.test.mjs checks for every system. */
export const CONTROL = process.platform === 'darwin' ? 28 : 32;
