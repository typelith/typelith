// Node reference for lith:fs. Keep Node's encoding overloads and error messages.
import * as fs from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Writable } from 'node:stream';

export { constants, Stats, Dirent, appendFileSync, chmodSync, existsSync, globSync,
  linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync,
  rmSync, rmdirSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
export { appendFile, chmod, glob, link, lstat, mkdir, mkdtemp, open, readdir,
  readlink, realpath, rm, rmdir, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';

// Node ignores extra rename arguments and would overwrite the destination.
function unsupported(syscall, from, to) {
  throw Object.assign(new Error(`ENOTSUP: operation not supported, ${syscall} '${from}' -> '${to}'`), { code: 'ENOTSUP', syscall });
}
export function renameSync(from, to, options) {
  if (options?.replace === false) unsupported('rename', from, to);
  return fs.renameSync(from, to);
}
export async function rename(from, to, options) {
  if (options?.replace === false) unsupported('rename', from, to);
  return fs.promises.rename(from, to);
}
export const exchangeSync = (a, b) => unsupported('exchange', a, b);
export const exchange = async (a, b) => exchangeSync(a, b);

function copyFlags(options) {
  if (typeof options === 'number') return options;
  return (options?.exclusive === true ? fs.constants.COPYFILE_EXCL : 0) |
    (options?.reflink === 'auto' ? fs.constants.COPYFILE_FICLONE : 0);
}
export const copyFileSync = (from, to, options) => fs.copyFileSync(from, to, copyFlags(options));
export const copyFile = (from, to, options) => fs.promises.copyFile(from, to, copyFlags(options));

// Node returns StatFs instances but does not export their constructor.
export class StatFs {
  type = 0;
  bsize = 0;
  blocks = 0;
  bfree = 0;
  bavail = 0;
  files = 0;
  ffree = 0;
}
export const statfsSync = (...args) => Object.assign(new StatFs(), fs.statfsSync(...args));
export const statfs = async (...args) => Object.assign(new StatFs(), await fs.promises.statfs(...args));

// A pooled Buffer may expose unrelated bytes through .buffer.
const owned = data => typeof data === 'string' ? data : new Uint8Array(data);
export const readFile = async (path, options) => owned(await fs.promises.readFile(path, options));
export const readFileSync = (path, options) => owned(fs.readFileSync(path, options));

export class FsFile extends File {
  constructor(path, options) {
    const name = typeof path === 'string' ? path : fileURLToPath(path);
    super([fs.readFileSync(name)], basename(name), {
      ...options, lastModified: options?.lastModified ?? fs.statSync(name).mtimeMs,
    });
  }
  async json() { return JSON.parse(await this.text()); }
}
export const file = (path, options) => new FsFile(path, options);

// readStream is a byte stream (BYOB readers work) that opens the file on the first read, like lith::io's Reader.
export const readStream = (p, o) => {
  let file = null;
  let position = 0;
  return new ReadableStream({
    type: 'bytes',
    autoAllocateChunkSize: o?.chunkSize ?? 65536,
    async pull(c) {
      file ??= await fs.promises.open(p, 'r');
      const view = c.byobRequest.view;
      const { bytesRead } = await file.read(view, 0, view.byteLength, position).catch(async e => {
        await file.close();
        file = null;
        throw e;
      });
      if (bytesRead === 0) {
        await file.close();
        file = null;
        c.close();
        c.byobRequest?.respond(0);
        return;
      }
      position += bytesRead;
      c.byobRequest.respond(bytesRead);
    },
    async cancel() {
      await file?.close();
      file = null;
    },
  }, { highWaterMark: 0 });
};
export const writeStream = (p, o) => Writable.toWeb(fs.createWriteStream(p, { flags: o?.append === true ? 'a' : 'w' }));
