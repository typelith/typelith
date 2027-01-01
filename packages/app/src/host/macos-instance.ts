import { PlatformError } from "@lapisui/capability-types";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { dlopen } from "lith:ffi";
import { constants, lstatSync, mkdirSync, open, unlinkSync, type FileHandle } from "lith:fs";
import { join } from "lith:path";
import { cwd, execPath } from "lith:process";
import { connect, listen, type Socket } from "lith:sockets";
import type * as Contract from "../contract.d.ts";
import { activationArgs, instanceDigest, primary } from "./instance.js";
import { launched } from "./launches.js";
import { parseLaunch } from "./macos-map.js";
import { Application } from "./macos-services.js";

const system = dlopen("/usr/lib/libSystem.B.dylib", {
  geteuid: { arguments: [], return: "uint32" },
  flock: { arguments: ["int32", "int32"], return: "int32" },
}).functions;
const LOCK_EX = 2, LOCK_NB = 4;
const LIMIT = 64 * 1024, TIMEOUT = 10000;

function endpoint(scope?: string): string {
  // macOS can remove idle files in the temporary directory after three days, even while the primary is running.
  const dir = join(Application.cacheDirectory(), ".lapis");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== system.geteuid() || (stat.mode & 0o077) !== 0)
    throw new PlatformError("PERMISSION_DENIED", "the single-instance directory must be private");
  // Leave room for a long sandbox container path. Darwin's sockaddr_un has 104 bytes including the terminating NUL.
  const key = instanceDigest(Application.identifier() ?? execPath, scope);
  const path = join(dir, key.slice(0, 16));
  if (new TextEncoder().encode(path).length >= 104) throw new PlatformError("TOO_LARGE", "cache path too long for a socket");
  return path;
}

async function checkPeer(socket: Socket): Promise<void> {
  if ((await socket.opened).peer?.uid !== system.geteuid())
    throw new PlatformError("PERMISSION_DENIED", "could not verify the user of the other instance");
}

async function forward(path: string, args: readonly string[]): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify({ args, from: cwd() }));
  if (bytes.length > LIMIT) throw new PlatformError("TOO_LARGE");
  const socket = connect({ path });
  const timer = setTimeout(() => { void socket.close(); }, TIMEOUT);
  try {
    await checkPeer(socket);
    const writer = socket.writable.getWriter();
    await writer.write(bytes);
    await writer.close();
    const reply = await socket.readable.getReader().read();
    if (reply.done || reply.value[0] !== 1) throw new PlatformError("INTERNAL", "activation was not accepted");
  } finally {
    clearTimeout(timer);
    await socket.close();
  }
}

function serve(path: string, lock: FileHandle): Contract.Instance {
  // Only the owner may remove the socket of a crashed process. Keep the lock file itself so contenders lock the same inode.
  const old = lstatSync(path, { throwIfNoEntry: false });
  if (old?.isSocket()) unlinkSync(path);
  const listener = listen({ path }, { allowHalfOpen: true });
  const readers = new Set<ReadableStreamDefaultReader<Uint8Array>>();
  let closed = false;
  const activations = queuedFeed<Contract.Activation>(async () => {
    closed = true;
    try {
      await listener.close();
      for (const reader of readers) await reader.cancel();
      unlinkSync(path);
    } finally { await lock.close(); }
  }, { discardOnClose: true });

  async function receive(socket: Socket): Promise<void> {
    const reader = socket.readable.getReader();
    readers.add(reader);
    let expired = false;
    const timer = setTimeout(() => { expired = true; void reader.cancel().catch(() => {}); }, TIMEOUT);
    try {
      await checkPeer(socket);
      const bytes = new Uint8Array(LIMIT);
      let size = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (size + chunk.value.length > LIMIT) return;
        bytes.set(chunk.value, size);
        size += chunk.value.length;
      }
      if (closed || expired) return;
      const launch = parseLaunch(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
      if (!launch) return;
      launched(launch.args, launch.from);
      activations.push({ args: launch.args });
      await socket.writable.getWriter().write(new Uint8Array([1]));
    } finally {
      clearTimeout(timer);
      readers.delete(reader);
      reader.releaseLock();
      await socket.close();
    }
  }

  async function accept(): Promise<void> {
    while (!closed) {
      const socket = await listener.accept();
      if (closed) { await socket.close(); return; }
      // A broken or untrusted client gets no acknowledgement and cannot stop the listener.
      void receive(socket).catch(() => {});
    }
  }
  void accept().catch(error => { if (!closed) activations.fail(new PlatformError("INTERNAL", error)); });
  return primary(activations);
}

export const acquireSingleInstance: typeof Contract.acquireSingleInstance = async opts => {
  try {
    const path = endpoint(opts?.scope);
    const lock = await open(path + ".lock", constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
    let owned = false;
    try {
      for (let attempt = 0; ; attempt++) {
        if (system.flock(lock.fd, LOCK_EX | LOCK_NB) === 0) {
          const instance = serve(path, lock);
          owned = true;
          return instance;
        }
        // The winner may still be between the lock and listen(). Retry only before any message was sent.
        try {
          await forward(path, activationArgs(opts?.args));
          return { isPrimary: false };
        } catch (error) {
          const code = (error as { code?: string }).code;
          if (attempt >= 100 || (code !== "ENOENT" && code !== "ECONNREFUSED")) throw error;
          await new Promise<void>(resolve => { setTimeout(resolve, 20); });
        }
      }
    } finally { if (!owned) await lock.close(); }
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PlatformError("INTERNAL", error);
  }
};
