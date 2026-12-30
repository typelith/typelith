// A content hash is not computed again while the files it was taken of are unchanged. Both hosts use it for what every command would
// otherwise read and hash at its start: source trees, the running compiler and libLLVM.
//
// The key is the path and the stat of each file (size, mtime, ctime, inode, device). It rests on ctime: a change of the content moves
// it, and no tool can set it back (`touch -r`, `cp -p` and tar restore only mtime). A file whose mtime or ctime is within RACY_MS of
// now could change again in the same clock tick, so it is not memoized. A host whose ctime is not the change time does not memoize.
const RACY_MS = 2000;

export interface StatIdentity { readonly size: number; readonly mtimeMs: number; readonly ctimeMs: number; readonly ino: number; readonly dev: number }

export interface StatMemoHost {
  stat(path: string): StatIdentity;
  /** The text of a record, undefined when it cannot be read. */
  read(path: string): string | undefined;
  /** Atomically, with the directories above. A failure only costs the record. */
  write(path: string, text: string): void;
  sha256(text: string): string;
  now(): number;
}

/** The result of `compute` for these files (paths below `base`; "" for whole paths), taken from a record when their stats are as then. */
export type StatMemo = (base: string, files: readonly string[], compute: () => string) => string;

/** `directory`: where records are kept, undefined for none (they then last as long as the process). */
export function statMemo(host: StatMemoHost, directory: () => string | undefined): StatMemo {
  const known = new Map<string, string>();
  return (base, files, compute) => {
    const newest = host.now() - RACY_MS;
    let fingerprint = `lith:stat-memo\0${base}\0`;
    for (const file of files) {
      const st = host.stat(base === "" ? file : `${base}/${file}`);
      if (st.mtimeMs > newest || st.ctimeMs > newest) return compute();
      fingerprint += `${file}\0${st.size}\0${st.mtimeMs}\0${st.ctimeMs}\0${st.ino}\0${st.dev}\n`;
    }
    const key = host.sha256(fingerprint);
    const held = known.get(key);
    if (held !== undefined) return held;
    const dir = directory(), record = dir === undefined ? undefined : `${dir}/${key}`;
    // The value, then its hash with the key: a damaged record is computed again
    const text = record === undefined ? undefined : host.read(record);
    const saved = text?.slice(0, 64);
    if (saved !== undefined && text!.slice(64) === host.sha256(key + saved)) {
      known.set(key, saved);
      return saved;
    }
    const value = compute();
    known.set(key, value);
    if (record !== undefined) host.write(record, value + host.sha256(key + value));
    return value;
  };
}
