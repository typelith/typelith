// Finds libLLVM (version pinned to 23): explicit `LITH_LIBLLVM` (throws at once if missing, no fallback) > the directory reported by `llvm-config --libdir` of `LITH_LLVM` (a bin directory) > the platform default.
// The candidate file name order is shared with the native host through `libLlvmNames`; if nothing is found it throws and says where it looked. Neither tests nor the driver may skip silently.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { libLlvmNames } from '../../compiler/src/driver/project/host-support.ts';
import { Llvm } from '../../llvm/src/index.ts';

export function openLlvm(path = findLibLlvm(), gate) {
  return Llvm.open(path, gate);
}

const NAMES = libLlvmNames(process.platform);

export function findLibLlvm(env = process.env) {
  const tried = [];
  if (env.LITH_LIBLLVM) {
    const resolved = resolve(env.LITH_LIBLLVM);
    if (existsSync(resolved)) return resolved;
    throw new Error(`LITH_LIBLLVM=${env.LITH_LIBLLVM} does not exist`);
  }
  const dirs = [];
  if (env.LITH_LLVM) {
    try {
      dirs.push(execFileSync(join(env.LITH_LLVM, 'llvm-config'), ['--libdir'], { encoding: 'utf8' }).trim());
    } catch {
      tried.push(`LITH_LLVM=${env.LITH_LLVM} (llvm-config not usable)`);
    }
    dirs.push(join(env.LITH_LLVM, '..', 'lib'));
    if (process.platform === 'win32') dirs.push(env.LITH_LLVM); // LLVM-C.dll sits in bin\
  }
  if (process.platform === 'darwin') dirs.push('/opt/homebrew/opt/llvm@23/lib', '/opt/homebrew/opt/llvm/lib');
  for (const dir of dirs) {
    for (const name of NAMES) {
      const file = resolve(join(dir, name));
      if (existsSync(file)) return file;
    }
    tried.push(dir);
  }
  throw new Error(`libLLVM 23 not found; looked at: ${tried.join(', ') || '(no candidates; set LITH_LIBLLVM or LITH_LLVM)'}`);
}
