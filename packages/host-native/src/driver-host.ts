// The native lith's DriverHost (packages/compiler/src/driver/host.ts) over lith:fs / lith:path / lith:process; the Node
// counterpart is packages/host-node/src/driver-host.mjs.

import type { DriverHost, RunResult } from "../../compiler/src/driver/host.ts";
import { appendFile, appendFileSync, chmodSync, rename, rm, statSync, linkSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFile, writeFileSync } from "lith:fs";
import { join } from "./host-path.ts";
import { arch, env, execPath, pid, platform, spawn, spawnSync, tmpdir } from "lith:process";
import { intlData } from "lith:native:compiler";
import { stableFileHash } from "./cache-inputs.ts";

import type { StartedTool } from "./live-work.ts";
import { readIfExists, TempNames } from "../../compiler/src/driver/project/host-support.ts";

/** The data generator linked into this `lith`, named by the executable. */
function intlDataOfThis(): DriverHost["intlData"] {
  let self: string | undefined;
  return {
    id: () => self ??= stableFileHash(execPath),
    generate: (locales, groups) => intlData([...locales], [...groups]),
  };
}

function runSync(cmd: string, args: readonly string[]): RunResult {
  const r = spawnSync(cmd, [...args]);
  if (r.error !== undefined) return { status: -1, stdout: "", stderr: String(r.error) };
  const decoder = new TextDecoder();
  return { status: r.status === null ? -1 : r.status, stdout: decoder.decode(r.stdout), stderr: decoder.decode(r.stderr) };
}

async function textOf(stream: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  let text = "";
  for (;;) {
    const part = await reader.read();
    if (part.done) return text + decoder.decode();
    text += decoder.decode(part.value, { stream: true });
  }
}

type Own = (start: () => StartedTool<RunResult>) => Promise<RunResult>;

/** A tool with its whole tree (clang starts lld, and both have to end). Its result comes once nothing holds its output. */
function startTool(cmd: string, args: readonly string[], cwd?: string): StartedTool<RunResult> {
  let child: ReturnType<typeof spawn>;
  try { child = spawn(cmd, [...args], { stdio: ["ignore", "pipe", "pipe"], group: true, ...(cwd === undefined ? {} : { cwd }) }); }
  catch (e) { return { tool: undefined, result: Promise.resolve({ status: -1, stdout: "", stderr: String(e) }) }; }
  const result = (async (): Promise<RunResult> => {
    const [out, err, st] = await Promise.all([textOf(child.stdout!), textOf(child.stderr!), child.exited]);
    return { status: st.status === null ? -1 : st.status, stdout: out, stderr: err };
  })();
  return { tool: { exited: result.then((r): number => r.status), kill: (signal?: string): void => { child.kill(signal ?? "SIGTERM", { tree: true }); }, identity: child.identity, tree: true }, result };
}

/** `own` starts a tool and waits for its result; a host that answers signals ends the tool with itself (LiveWork.tool). */
let uid: number | undefined;

/** The user this process runs as. There is no primitive for it: what a new directory belongs to tells. */
function ownUid(): number {
  if (uid === undefined) {
    const made = mkdtempSync(join(tmpdir(), "lith-own-"));
    try { uid = statSync(made).uid; } finally { rmSync(made, { recursive: true, force: true }); }
  }
  return uid;
}

export function createNativeDriverHost(own: Own = start => start().result): DriverHost {
  const temps = new TempNames(pid);
  return {
    validateRegExp: (pattern: string, flags: string) => { new RegExp(pattern, flags); },
    intlData: intlDataOfThis(),
    platform,
    arch,
    env: (name: string): string | undefined => env[name],
    exists: (path: string): boolean => existsSync(path),
    readFile: (path: string): Uint8Array => readFileSync(path),
    readFileIfExists: (path: string): Uint8Array | undefined => readIfExists<Uint8Array>(readFileSync, path),
    writeFile: (path: string, data: Uint8Array | string): void => writeFileSync(path, data),
    // Unique O_EXCL temp in the same directory, fsync, rename; the original is untouched on failure. Not durable: the same without the
    // fsync. The file always gets `mode`: written over an old one, `atomic` alone would keep that one's permissions, and dev.json holds
    // a token that others must not read.
    writeFileAtomic: (path: string, data: Uint8Array, durable = true, mode = 0o666): void => {
      const temp = temps.next(path);
      try {
        writeFileSync(temp, data, durable ? { atomic: true, mode } : { flag: "wx", mode });
        renameSync(temp, path);
      } catch (error) {
        rmSync(temp, { force: true });
        throw error;
      }
    },
    cacheFs: {
      link: linkSync,
      rename: renameSync,
      temp: (path) => temps.next(path),
      remove: (path) => { rmSync(path, { recursive: true, force: true }); },
      append: (path, text) => { appendFileSync(path, text); },
      appendSize(path, count) {
        appendFileSync(path, new Uint8Array(count));
        return statSync(path)?.size ?? 0;
      },
      list(path) {
        const out: { name: string; changed: number }[] = [];
        for (const name of readdirSync(path)) {
          const st = statSync(join(path, name), { throwIfNoEntry: false });
          if (st !== undefined) out.push({ name, changed: st.ctimeMs });
        }
        return out;
      },
    },
    background: {
      write: (path, data) => writeFile(path, data),
      append: (path, text) => appendFile(path, text),
      rename: (from, to) => rename(from, to),
      remove: (path) => rm(path, { recursive: true, force: true }),
    },
    mkdirp: (path: string): void => {
      mkdirSync(path, { recursive: true });
    },
    keepPrivate: (dir: string): boolean => {
      const { uid, mode } = statSync(dir);
      if (uid !== ownUid()) return false;
      if (mode & 0o077) chmodSync(dir, 0o700);
      return true;
    },
    run: runSync,
    runTool: (cmd, args, cwd) => own(() => startTool(cmd, args, cwd)),
    join: (...parts: string[]): string => join(...parts),
  };
}
