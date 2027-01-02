import { execFileSync } from 'node:child_process';
import * as nodePath from 'node:path';

const UNTRACKED_ROOTS = ['crates/', 'packages/', 'tools/', 'formal/', 'tsrs/'];

/** `file` as git names it: relative to `root` and with '/', also on Windows. The plan of the tests knows a file only by this name. */
export const gitName = (root, file, paths = nodePath) => paths.relative(root, paths.resolve(root, file)).split(paths.sep).join('/');

export function tracked(root) {
  const cached = execFileSync('git', ['ls-files', '-z', '--cached'], { cwd: root, encoding: 'utf8', maxBuffer: 32 << 20 }).split('\0').filter(Boolean);
  const others = execFileSync('git', ['ls-files', '-z', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 32 << 20 })
    .split('\0')
    .filter(f => UNTRACKED_ROOTS.some(prefix => f.startsWith(prefix)));
  return others.length === 0 ? cached : [...new Set([...cached, ...others])];
}
