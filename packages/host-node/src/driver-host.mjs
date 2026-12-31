// The Node host's DriverHost for @typelith/compiler/driver: file system and child processes.
// The Worker pool is in driver-pool.mjs. The tier0 cache uses only readFileIfExists / writeFileAtomic here
// (content-addressed layout where the file is the key).

import { spawn, spawnSync } from "node:child_process";
import { openSync, closeSync, fstatSync, readSync, appendFileSync, chmodSync, statSync, linkSync, rm, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, mkdtempDisposableSync, lstatSync } from "node:fs";
import { appendFile, rename, rm as remove, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadRegexValidator } from "../../llvm/src/host/ffi-node.mjs";
import { readIfExists } from "../../compiler/src/driver/project/host-support.ts";
import { OUTPUT_GRACE_MS } from "../../compiler/src/driver/started-program.ts";
import { tempPathFor, writeFileAtomicSync } from "./atomic-file.mjs";
import { fileSha256 } from "./file-hash.mjs";
import { INTL_DATA } from "../../compiler/src/driver/project/intl-data.ts";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

const TOOL_OUTPUT_LIMIT = 1 << 26;

/** A tool in a process group of its own: clang starts lld, and both have to end. */
function startTool(cmd, args, env, cwd) {
  // Ctrl-C must reach the driver before the linker can exit and orphan its helpers.
  const child = spawn(cmd, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"], detached: true, windowsHide: true });
  const out = { stdout: [], stderr: [] };
  let bytes = 0;
  const result = new Promise((resolve) => {
    child.once("error", e => resolve({ status: -1, stdout: "", stderr: String(e) }));
    // A Windows helper can keep the pipes open even after its parent is gone and taskkill can no longer find the tree.
    if (process.platform === "win32") child.once("exit", () => {
      const timer = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, OUTPUT_GRACE_MS);
      child.once("close", () => clearTimeout(timer));
    });
    child.once("close", code => resolve(bytes > TOOL_OUTPUT_LIMIT
      ? { status: -1, stdout: "", stderr: `${cmd}: tool output exceeded ${TOOL_OUTPUT_LIMIT} bytes (ENOBUFS)` }
      : { status: code ?? -1, stdout: Buffer.concat(out.stdout).toString(), stderr: Buffer.concat(out.stderr).toString() }));
  });
  const kill = (signal = "SIGTERM") => {
    if (child.pid === undefined) return;
    if (process.platform === "win32") {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
      const tree = spawn(taskkill, ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: OUTPUT_GRACE_MS });
      tree.once("error", () => child.kill("SIGKILL"));
      tree.once("exit", code => { if (code !== 0) child.kill("SIGKILL"); });
    } else try { process.kill(-child.pid, signal); } catch (e) { if (e.code !== "ESRCH") throw e; }
  };
  // Count both pipes together, before decoding. Keep draining until close even if a helper inherited a pipe.
  for (const name of ["stdout", "stderr"]) child[name].on("data", chunk => {
    if (bytes > TOOL_OUTPUT_LIMIT) return;
    bytes += chunk.length;
    if (bytes <= TOOL_OUTPUT_LIMIT) out[name].push(chunk);
    else {
      out.stdout.length = out.stderr.length = 0;
      kill("SIGKILL");
    }
  });
  return { exited: result.then(r => r.status), kill, result };
}

/** The generator linked into the native `lith` whose checker this host uses. */
function nodeIntlData() {
  let binary;
  const lith = () => binary ??= nativeLith({ checkerOnly: true });
  return {
    id: () => fileSha256(lith()),
    generate(locales, groups) {
      using dir = mkdtempDisposableSync(join(tmpdir(), "lith-intl-"));
      const out = join(dir.path, "data");
      const r = spawnSync(lith(), [INTL_DATA, locales.join(","), groups.join(","), out], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`intl data: ${lith()} failed (${r.signal ?? "exit " + r.status})\n${r.stderr ?? r.error?.message}`);
      return new Uint8Array(readFileSync(out));
    },
  };
}

/** `own` waits for the result of a tool; a host that answers signals ends the tool with itself (LiveWork.tool). */
export function createNodeDriverHost(env = process.env, own = (tool, result) => result) {
  return {
    intlData: nodeIntlData(),
    validateRegExp: loadRegexValidator(env.LITH_RUNTIME_LIBRARY),
    platform: process.platform,
    arch: process.arch,
    env(name) {
      return env[name];
    },
    exists(path) {
      return existsSync(path);
    },
    readFile(path) {
      const b = readFileSync(path);
      return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    },
    readFileIfExists(path, shared = false) {
      if (shared) {
        const fd = readIfExists(p => openSync(p, "r"), path);
        if (fd === undefined) return undefined;
        try {
          const bytes = new Uint8Array(new SharedArrayBuffer(fstatSync(fd).size));
          let at = 0;
          while (at < bytes.length) {
            const n = readSync(fd, bytes, at, bytes.length - at, null);
            if (!n) return bytes.subarray(0, at);
            at += n;
          }
          return bytes;
        } finally {
          closeSync(fd);
        }
      }
      const b = readIfExists(readFileSync, path);
      return b === undefined ? undefined : new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    },
    writeFile(path, data) {
      writeFileSync(path, data);
    },
    writeFileAtomic(path, data, durable, mode) {
      writeFileAtomicSync(path, data, mode, durable);
    },
    cacheFs: {
      link: linkSync,
      rename: renameSync,
      temp: tempPathFor,
      remove: path => rm(path, { recursive: true, force: true }, () => {}),
      append: (path, text) => appendFileSync(path, text),
      appendSize(path, count) {
        appendFileSync(path, new Uint8Array(count));
        return statSync(path)?.size ?? 0;
      },
      list(path) {
        const out = [];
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
      rename,
      remove: path => remove(path, { recursive: true, force: true }),
    },
    mkdirp(path, mode) {
      mkdirSync(path, { recursive: true, mode: mode ?? 0o777 });
    },
    keepPrivate(dir, aside) {
      // Windows has no user ids: every file there reads as that of user 0
      const { uid, mode } = statSync(dir);
      if (uid !== (process.getuid?.() ?? 0) || lstatSync(dir).uid !== uid) return "refused";
      // Moved first: closed where it stands, another process would take what is in it for ours
      const move = mode & 0o022 && aside !== undefined ? aside : undefined;
      if (move !== undefined) renameSync(dir, move);
      const at = move ?? dir;
      if (mode & 0o077) try {
        chmodSync(at, mode & 0o700);
      } catch { /* a read-only mount */ }
      if (!(mode & 0o022)) return "private";
      const closable = !(statSync(at).mode & 0o022);
      if (move !== undefined) {
        // left open: moved back into place, it is set aside again
        if (closable) chmodSync(move, mode & 0o7777);
        else renameSync(move, dir);
      }
      return closable ? "was-open" : "refused";
    },
    run(cmd, args) {
      const r = spawnSync(cmd, args, { env, encoding: "utf8", maxBuffer: TOOL_OUTPUT_LIMIT });
      if (r.error) return { status: -1, stdout: "", stderr: String(r.error) };
      return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
    },
    runTool(cmd, args, cwd) {
      const tool = startTool(cmd, args, env, cwd);
      return own(tool, tool.result);
    },
    join(...parts) {
      return join(...parts);
    },
  };
}
