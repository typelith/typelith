import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "lith:fs";
import { dirname, resolve } from "./host-path.ts";
import { alive } from "lith:process";
import { type ControlIO } from "../../compiler/src/driver/commands/control.ts";

export const controlIO: ControlIO = {
  dirname, resolve: (dir, file) => resolve(dir, file), exists: existsSync,
  realpath: path => existsSync(path) ? realpathSync(path) : path,
  isFile: path => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true,
  isDirectory: path => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true,
  alive,
  read: path => readFileSync(path, "utf8"),
  save: (path, data) => writeFileSync(path, Uint8Array.fromBase64(data), { atomic: true }),
  note: text => console.error(text),
  connect(url, _timeout, open, message, close) {
    const socket = new WebSocket(url);
    socket.onopen = open;
    socket.onmessage = event => message(String(event.data));
    socket.onerror = close;
    socket.onclose = close;
    return { send: text => socket.send(text), close: () => socket.close() };
  },
};
