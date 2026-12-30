import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import * as control from "../../../compiler/src/driver/commands/control.ts";
import * as inspect from "../../../compiler/src/driver/commands/inspect.ts";
import { writeFileAtomicSync } from "../atomic-file.mjs";

export const controlIO = {
  dirname, resolve, exists: existsSync,
  realpath(path) { try { return realpathSync(path); } catch { return path; } },
  isFile: path => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true,
  isDirectory: path => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true,
  alive(pid) {
    try { process.kill(pid, 0); return true; } catch { return false; }
  },
  read: path => readFileSync(path, "utf8"),
  save: (path, data) => writeFileAtomicSync(path, Buffer.from(data, "base64")),
  note: text => console.error(text),
  connect(url, timeout, open, message, close) {
    // The driver owns the deadline, including the opening handshake.
    const socket = new WebSocket(url);
    socket.addEventListener("open", open, { once: true });
    socket.addEventListener("message", event => message(event.data));
    socket.addEventListener("error", close, { once: true });
    socket.addEventListener("close", close, { once: true });
    return { send: text => socket.send(text), close: () => socket.close() };
  },
};

export const discover = (cwd, watch) => control.discover(controlIO, cwd, watch);
export const inspectCommand = (cwd, watch, args, timeout) => inspect.inspectCommand(controlIO, cwd, watch, args, timeout);
