// Worker thread for @lapisui/app acquireSingleInstance on Windows: listens on a per-app Win32 named pipe
// (`\\.\pipe\LithSingleInstance_<name>`) and forwards secondary-instance argv payloads to parentPort.
import { parentPort, workerData } from "lith:worker";
import { lastError, readU32, wide } from "@typelith/bindgen-windows/win32";
import { CloseHandle, ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, ReadFile } from "../gen/windows.gen.js";

const PIPE_ACCESS_INBOUND = 0x00000001;
const PIPE_TYPE_BYTE = 0x00000000;
const PIPE_READMODE_BYTE = 0x00000000;
const PIPE_WAIT = 0x00000000;
const FILE_FLAG_FIRST_PIPE_INSTANCE = 0x00080000;
const PIPE_UNLIMITED_INSTANCES = 255;
const MAX_PAYLOAD = 64 * 1024;
const ERROR_PIPE_CONNECTED = 535;
const INVALID_HANDLE_VALUE = (1n << 64n) - 1n;

const port = parentPort!;
const { pipeName } = workerData as { pipeName: string };
const pipeWide = wide(pipeName);
const decoder = new TextDecoder();

function readAll(handle: bigint): string {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const buf = new Uint8Array(4096);
  const readOut = new Uint8Array(4);
  for (;;) {
    const ok = ReadFile(handle, buf, buf.length, readOut, 0n);
    const n = readU32(readOut, 0);
    if (n > 0) {
      if (n > MAX_PAYLOAD - total) return "";
      chunks.push(buf.slice(0, n));
      total += n;
    }
    if (ok === 0 || n === 0) break;
  }
  const merged = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { merged.set(c, at); at += c.length; }
  return decoder.decode(merged);
}

function makePipe(first: boolean): bigint {
  return CreateNamedPipeW(
    pipeWide,
    first ? (PIPE_ACCESS_INBOUND | FILE_FLAG_FIRST_PIPE_INSTANCE) : PIPE_ACCESS_INBOUND,
    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
    PIPE_UNLIMITED_INSTANCES, MAX_PAYLOAD, MAX_PAYLOAD, 0, 0n,
  );
}

let pipe = makePipe(true);
if (pipe === 0n || pipe === INVALID_HANDLE_VALUE) {
  port.postMessage({ type: "ready", error: lastError() || -1 });
} else {
  port.postMessage({ type: "ready", error: 0 });
  for (;;) {
    const connected = ConnectNamedPipe(pipe, 0n);
    const ok = connected !== 0 || lastError() === ERROR_PIPE_CONNECTED;
    // Pre-create the next instance before reading and closing `pipe` so concurrent secondary launches never see a gap.
    const nextPipe = makePipe(false);
    let stop = false;
    if (ok) {
      const text = readAll(pipe).trim();
      if (text === "__LITH_CLOSE__") {
        stop = true;
      } else if (text.length > 0) {
        try {
          const parsed = JSON.parse(text) as { args?: string[] };
          port.postMessage({ type: "activation", args: Array.isArray(parsed.args) ? parsed.args : [] });
        } catch {
          // Ignore malformed payloads from unrelated writers.
        }
      }
      DisconnectNamedPipe(pipe);
    }
    CloseHandle(pipe);
    if (stop) {
      if (nextPipe !== 0n && nextPipe !== INVALID_HANDLE_VALUE) CloseHandle(nextPipe);
      break;
    }
    if (nextPipe === 0n || nextPipe === INVALID_HANDLE_VALUE) break;
    pipe = nextPipe;
  }
}
port.close();
