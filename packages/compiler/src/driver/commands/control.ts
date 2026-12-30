import type { WatchSupport } from "../cli-host.ts";
import type { FrontendDiag } from "../../fe/base.ts";
import type { WatchInputs } from "../watch/watch-paths.ts";
import { decodePacket, encodePacket } from "../../host/cdp.ts";
import { inspect, type Control } from "./inspect.ts";

interface Channel {
  send(text: string): void;
  close(): void;
}

export interface ControlIO {
  resolve(dir: string, file: string): string;
  realpath?(path: string): string;
  dirname(path: string): string;
  exists(path: string): boolean;
  isFile(path: string): boolean;
  isDirectory(path: string): boolean;
  alive(pid: number): boolean;
  read(path: string): string;
  save(path: string, base64: string): void;
  /** Tell the person at the terminal, not the reader of the output. */
  note?(text: string): void;
  connect(url: string, timeout: number, open: () => void, message: (text: string) => void, close: () => void): Channel;
}

class Unavailable extends Error {
  readonly exitCode = 2;
  constructor() { super("No live worktree session. Start lith dev."); }
}

class RpcFailure extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

interface Endpoint { host: string; port: number; pid: number; controlToken: string }
interface Packet {
  jsonrpc: string;
  id?: number;
  method?: string;
  params?: unknown;
  error?: { code: number; message: string };
  result?: unknown;
}
interface Isolates { activeIsolate: number; isolates: { thread: number; state: string }[] }
/** Whether the sources a dev session read last are free of errors, and what the front end said about them. */
export interface SourceCheck { readonly ok: boolean; readonly diagnostics: readonly FrontendDiag[] }
interface ResidentStatus { entry?: string; state: string; revision: number; checked?: SourceCheck; inputs?: WatchInputs }

/** Why the watch of `entry` did not get the lock of its project, whose directory is `root`, and what to do. */
export function lockRefused(io: ControlIO, root: string, entry: string): string {
  const dir = io.resolve(root, ".lith");
  let holder: { pid?: unknown; entry?: unknown } | null = null;
  try { holder = decodePacket(io.read(io.resolve(dir, "dev.json"))) as { pid?: unknown; entry?: unknown } | null; } catch { /* none yet */ }
  const pid = holder?.pid;
  const own = io.dirname(entry);
  const apart = own === root ? "" : ` If ${entry} is a project of its own, put a package.json in ${own}.`;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1 || !io.alive(pid)) {
    return `Cannot lock ${io.resolve(dir, "dev.lock")}: another lith watch of the project ${root} is starting, or the file cannot be written.${apart}`;
  }
  return `The project ${root} already has a lith watch: process ${pid}, running ${String(holder!.entry)}. A project has one at a time. Stop it first.${apart}`;
}

// Never cross a worktree boundary or follow a symlink into another session.
export function discover(io: ControlIO, cwd: string, watch: WatchSupport): string {
  for (let dir = io.resolve(cwd, "."); ; dir = io.dirname(dir)) {
    const root = io.resolve(dir, ".lith");
    const file = io.resolve(root, "dev.json");
    if (!io.exists(file) && io.exists(root) && io.isDirectory(root)) {
      // Another user's .lith is closed to this one: say that, not "no session"
      try { io.read(file); } catch (e) { if (/EACCES|EPERM/.test(String(e))) throw new Error(`Cannot read ${file}: run lith as the user who runs the session.`, { cause: e }); }
    }
    if (io.exists(file)) {
      const lock = io.resolve(root, "dev.lock");
      if (!io.isDirectory(root) || !io.isFile(file) || !io.isFile(lock)) throw new Unavailable();
      let data: Endpoint;
      try { data = decodePacket(io.read(file)) as Endpoint; } catch { throw new Unavailable(); }
      if (!data || data.host !== "127.0.0.1" || !Number.isInteger(data.port) || data.port < 1 || data.port > 65535 ||
          !Number.isSafeInteger(data.pid) || data.pid < 1 || typeof data.controlToken !== "string" ||
          !/^[a-f0-9]{64}$/.test(data.controlToken) || !io.alive(data.pid)) throw new Unavailable();
      const library = watch.library();
      let unlock: () => void;
      try { unlock = watch.acquireDevSession(library, lock); }
      catch { return "ws://127.0.0.1:" + data.port + "/rpc/" + data.controlToken; }
      unlock();
      throw new Unavailable();
    }
    if (io.exists(io.resolve(dir, ".git")) || dir === io.dirname(dir)) throw new Unavailable();
  }
}

/** For a command whose work is long: a replay, and the wait for a build. */
const LONG_LIMIT_MS = 600000;

// Only outer JSON-RPC reaches the CLI. The gateway retains the TC-A0 HMAC keys.
async function session(io: ControlIO, cwd: string, watch: WatchSupport, run: (control: Control) => Promise<unknown>,
  timeout: number): Promise<unknown> {
  const url = discover(io, cwd, watch);
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let next = 0;
  let failure: Error | undefined;
  let pause: unknown;
  let wake: (() => void) | undefined;
  let ready: () => void;
  let abort: (error: Error) => void;
  const opened = new Promise<void>((resolve, reject) => { ready = resolve; abort = reject; });
  const stop = (error: Error): void => {
    if (failure) return;
    failure = error;
    wake?.();
    abort(error);
    for (const item of pending.values()) item.reject(error);
    pending.clear();
  };
  // The deadline is for a session that does not answer. A build may take longer, and one that compiles or links does not answer
  // meanwhile: from the word that this command waits for a build to the word that it ended, LONG_LIMIT_MS holds instead.
  const expire = (): void => stop(new Error("Inspector deadline exceeded"));
  let deadline = setTimeout(expire, timeout);
  let noted = false, building = false;
  const message = (text: string): void => {
    try {
      const packet = decodePacket(text) as Packet;
      if (packet.jsonrpc !== "2.0") throw new Error();
      if (packet.id === undefined) {
        if (typeof packet.method !== "string") throw new Error();
        if (packet.method === "Lith.statusChanged") {
          const before = building;
          building = (packet.params as ResidentStatus).state === "building";
          // Another save during a build does not start its limit again
          if (!building || !before) {
            clearTimeout(deadline);
            deadline = building
              ? setTimeout(() => stop(new Error("The dev session has been building for " + LONG_LIMIT_MS / 60000 + " minutes")), LONG_LIMIT_MS)
              : setTimeout(expire, timeout);
          }
          if (building && !noted) {
            noted = true;
            io.note?.("Waiting for the build of the dev session.");
          }
        }
        if (packet.method === "Debugger.paused" || packet.method === "Debugger.resumed") {
          pause = packet.method === "Debugger.paused" ? packet.params : undefined;
          wake?.();
        }
        return;
      }
      const item = pending.get(packet.id);
      if (!item || (packet.result === undefined) === (packet.error === undefined)) throw new Error();
      if (packet.error) item.reject(new RpcFailure(packet.error.code, packet.error.message));
      else item.resolve(packet.result);
      pending.delete(packet.id);
    } catch { stop(new Error("Invalid gateway response")); }
  };
  const socket = io.connect(url, timeout, () => ready(), message, () => stop(new Unavailable()));
  const call = (method: string, params: object, isolate?: number): Promise<unknown> => {
    if (failure) throw failure;
    const id = ++next;
    return new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.send(encodePacket({ jsonrpc: "2.0", id, method, params, isolate }));
    });
  };
  try {
    await opened;
    return await run({
      call,
      resolve: file => {
        const p = io.resolve(cwd, file);
        return io.realpath ? io.realpath(p) : p;
      },
      save: (file, data) => io.save(io.resolve(cwd, file), data),
      async waitPaused(isolate) {
        // A non-focused worker can pause without sending this frontend an event.
        for (;;) {
          const list = await call("Lith.getIsolates", {}) as Isolates;
          const target = list.isolates.find(t => t.thread === (isolate ?? list.activeIsolate));
          if (target?.state === "paused") {
            return { state: "PAUSED", target, snapshot: target.thread === list.activeIsolate ? pause : undefined };
          }
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, 100);
            wake = () => { clearTimeout(timer); resolve(); };
          });
          wake = undefined;
        }
      },
    });
  } finally {
    clearTimeout(deadline);
    socket.close();
  }
}

export function inspectCommand(io: ControlIO, cwd: string, watch: WatchSupport, args: readonly string[],
  timeout = 30000): Promise<unknown> {
  // A replay restarts the target and plays a whole tape: it is not a 30 s request.
  return session(io, cwd, watch, control => inspect(control, args), args[0] === "replay" ? LONG_LIMIT_MS : timeout);
}

/** What a dev session of `entry` in this worktree says about its sources; undefined when there is none, or it cannot tell. */
export async function residentCheck(io: ControlIO, cwd: string, watch: WatchSupport, entry: string, warn: (text: string) => void): Promise<(ResidentStatus & { readonly checked: SourceCheck }) | undefined> {
  try {
    const status = await session(io, cwd, watch, control => control.call("Lith.check", {}, undefined), 30000) as ResidentStatus;
    const resolved = io.resolve(cwd, entry);
    const canonical = io.realpath ? io.realpath(resolved) : resolved;
    const { checked } = status;
    if (checked !== undefined && (status.entry === resolved || status.entry === canonical) && Number.isSafeInteger(status.revision) &&
        typeof checked.ok === "boolean" && Array.isArray(checked.diagnostics)) return { ...status, checked };
  } catch (error) {
    // A session that answers badly or not at all must not fail a check that can be made here
    if (!(error instanceof Unavailable)) warn(`lith: the running lith dev did not answer, checking here: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return undefined;
}
