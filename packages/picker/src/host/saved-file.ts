// Saving in the desktop hosts, whose dialogs answer a path.
import type * as Contract from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { platform } from "lith:process";
import { chmod, lstat, open, realpath, rename, rm, stat, writeFile, writeStream } from "lith:fs";

const DENIED: readonly (string | undefined)[] = ["EACCES", "EPERM", "EROFS"];

function failure(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error;
  return new PlatformError(DENIED.includes((error as { code?: string }).code) ? "PERMISSION_DENIED" : "INTERNAL", error);
}

/** The file `path` leads to when it is a symbolic link. */
async function follow(path: string): Promise<string> {
  const info = await lstat(path, { throwIfNoEntry: false });
  if (info === undefined || !info.isSymbolicLink()) return path;
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") throw new PlatformError("UNSUPPORTED_OPTION", `${path} is a link to a file that does not exist`);
    throw error;
  }
}

/** An empty temporary file beside `target`, with the permission bits of the file it will replace. */
async function temporary(target: string): Promise<string> {
  const old = await stat(target, { throwIfNoEntry: false });
  if (old !== undefined) {
    if (!old.isFile()) throw new PlatformError("UNSUPPORTED_OPTION", `${target} is not a file`);
    // the directory alone decides about a rename: a write-protected file would be replaced
    await (await open(target, "r+")).close();
  }
  // not named after the target: a long name has no room for a suffix
  const slash = target.lastIndexOf("/");
  const parent = target.slice(0, (platform === "win32" ? Math.max(slash, target.lastIndexOf("\\")) : slash) + 1);
  const temp = `${parent}.lapis-${Math.floor(Math.random() * 1e9)}.part`;
  await writeFile(temp, new Uint8Array(0), { flag: "wx" });
  try {
    if (old !== undefined && (await stat(temp)).mode !== old.mode) await chmod(temp, old.mode & 0o7777);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return temp;
}

/** Bytes go to a temporary file beside the target (what `path` leads to), which replaces it only when the writable is closed. A lease
 *  closed first, an aborted writable and a refused replacement remove the temporary file and leave the target as it was.
 *  `settled` is told how it ended. */
export async function savedFile(path: string, name: string, settled: (written: boolean) => void = () => {}): Promise<Contract.SavedFile> {
  let target: string, temp: string;
  try {
    target = await follow(path);
    temp = await temporary(target);
  } catch (error) {
    throw failure(error);
  }
  const writer = writeStream(temp, { append: true }).getWriter();
  let commit: Promise<void> | undefined;
  let rollback: Promise<void> | undefined;
  async function replace(): Promise<void> {
    try {
      await writer.close();
      const handle = await open(temp, "r+");
      try { await handle.sync(); } finally { await handle.close(); } // or a power cut may leave the new name on an empty file
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      settled(false);
      throw failure(error);
    }
    settled(true);
  }
  async function giveUp(): Promise<void> {
    await writer.abort().catch(() => undefined);
    await rm(temp, { force: true });
    settled(false);
  }
  /** After a finished or failed save there is nothing to give up. */
  const close = (): Promise<void> => commit === undefined ? rollback ??= giveUp() : commit.catch(() => undefined);
  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      try { await writer.write(chunk); } catch (error) { throw failure(error); }
    },
    close() {
      if (rollback !== undefined) throw new PlatformError("INTERNAL", `${name} was not saved: its lease is closed`);
      return commit ??= replace();
    },
    abort: close,
  });
  return { name, writable, close, [Symbol.asyncDispose]: close };
}

/** PickedFile.createWritable for the file at `path`; `changed` runs after each save. */
export class Saves {
  readonly #path: string;
  readonly #name: string;
  readonly #changed: () => void;
  readonly #open = new Set<Contract.SavedFile>();
  #closed = false;
  constructor(path: string, name: string, changed: () => void) {
    this.#path = path;
    this.#name = name;
    this.#changed = changed;
  }

  async create(): Promise<WritableStream<Uint8Array>> {
    const saved: Contract.SavedFile = await savedFile(this.#path, this.#name, written => {
      this.#open.delete(saved);
      if (written) this.#changed();
    });
    this.#open.add(saved);
    if (this.#closed) await saved.close();
    return saved.writable;
  }

  /** Gives up the unfinished ones. */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#open].map(saved => saved.close()));
  }
}

/** Copies `source` into `saved`; a failure on either side rolls the target back. */
export async function exportTo(saved: Contract.SavedFile, source: Contract.Source | Blob): Promise<"written"> {
  try {
    const stream = source instanceof Blob ? source.stream() : await source.openStream();
    await stream.pipeTo(saved.writable);
    return "written";
  } finally {
    await saved.close();
  }
}
