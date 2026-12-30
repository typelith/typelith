import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileSha256 } from './file-hash.mjs';
import { findLibLlvm } from './libllvm.mjs';
import { publishFileSync, publishedFileExists, tempPathFor } from './atomic-file.mjs';

/** `flags`: how to link against another system than this one. */
export function remoteShim(env, cache, flags = []) {
  const win = process.platform === 'win32';
  const name = process.platform === 'darwin' ? 'liblith_orc_remote.dylib' : win ? 'lith_orc_remote.dll' : 'liblith_orc_remote.so';
  if (env.LITH_HOME) return resolve(env.LITH_HOME, 'lib', name);
  const src = fileURLToPath(new URL('../../llvm/native/orc-remote.cpp', import.meta.url));
  const llvm = findLibLlvm(env);
  const bin = env.LITH_LLVM ?? join(dirname(dirname(llvm)), 'bin');
  const include = env.LITH_LLVM_INCLUDE ?? join(dirname(bin), 'include');
  const clang = join(bin, win ? 'clang++.exe' : 'clang++');
  // A shim for another system, or for a release, brings its own
  const rpath = win || flags.length > 0 ? [] : ['-Wl,-rpath,' + dirname(llvm)];
  // An upgrade in place keeps every path, so the key holds what the paths name.
  const key = createHash('sha256').update(JSON.stringify([fileSha256(src), llvm, fileSha256(llvm), clang, fileSha256(clang), include, flags, rpath])).digest('hex');
  const dir = join(cache, 'llvm-remote', key);
  const output = resolve(dir, name);
  if (publishedFileExists(output)) return output;
  mkdirSync(dir, { recursive: true });
  const tmp = tempPathFor(output);
  try {
    if (win) {
      const libs = execFileSync(join(bin, 'llvm-config.exe'), ['--libs', 'orcjit', 'jitlink', 'native'], { encoding: 'utf8' })
        .trim().split(/\s+/).filter(Boolean);
      const sysLibs = ['-lpsapi', '-lshell32', '-lole32', '-luuid', '-ladvapi32', '-lws2_32', '-lntdll'];
      execFileSync(clang, [
        '-std=c++17', '-shared', '-fuse-ld=lld', '-fms-runtime-lib=static', '-fno-exceptions', '-fno-rtti',
        `-I${include}`, src, ...libs, ...sysLibs, '-o', tmp,
      ]);
    } else {
      // The releases of llvm.org have no RTTI (Homebrew's have): a shim with RTTI would then miss the typeinfo of LLVM's classes.
      const config = join(bin, 'llvm-config');
      const rtti = !existsSync(config) || execFileSync(config, ['--has-rtti'], { encoding: 'utf8' }).trim() !== 'NO';
      // Without it the library is named after the temporary file
      const named = process.platform === 'darwin' ? ['-Wl,-install_name,@rpath/' + name] : [];
      execFileSync(clang, [...flags, ...named, ...rpath, '-std=c++17', '-shared', '-fPIC', '-fvisibility=hidden', ...(rtti ? [] : ['-fno-rtti']), `-I${include}`, src, llvm, '-o', tmp]);
    }
    publishFileSync(tmp, output);
  } finally {
    rmSync(tmp, { force: true });
  }
  return output;
}
