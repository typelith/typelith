// Windows (@lapisui/app): single instance (named mutex + named pipe IPC + AllowSetForegroundWindow),
// launches (cold-start argv + single-instance pipe activations), revealFile (SHOpenFolderAndSelectItems),
// locale (GetUserDefaultLocaleName / GetLocaleInfoEx), and typed unsupported errors.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type UserAction } from "@lapisui/capability-types";
import { latestFeed } from "@lapisui/capability-types/feed";
import { digest, toHex } from "lith:crypto";
import { argv } from "lith:process";
import { existsSync } from "lith:fs";
import { resolve } from "lith:path";
import { Worker } from "lith:worker";
import { fromWide, lastError, readU32, wide } from "@typelith/bindgen-windows/win32";
import {
  AllowSetForegroundWindow, CloseHandle, CoInitializeEx, CoUninitialize, CreateFileW, CreateMutexW,
  FlushFileBuffers, GetCurrentProcessId, GetLocaleInfoEx, GetNamedPipeServerProcessId, GetUserDefaultLocaleName,
  ILCreateFromPathW, ILFree, ProcessIdToSessionId, ReleaseMutex, SHOpenFolderAndSelectItems, WriteFile,
} from "../gen/windows.gen.js";
import { LaunchHub } from "./launch-hub.js";

const ERROR_ALREADY_EXISTS = 183;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PIPE_BUSY = 231;
const GENERIC_WRITE = 0x40000000;
const OPEN_EXISTING = 3;
/** How long a launch waits for the running instance to take its arguments, and close() for the listening thread to end. */
const LAUNCH_MS = 10_000;
const STOP_MS = 5000;
const INVALID_HANDLE_VALUE = (1n << 64n) - 1n;
const COINIT_APARTMENTTHREADED = 0x2;
const LOCALE_IMEASURE = 0x0000000d;
const LOCALE_SSHORTTIME = 0x00000079;

const winLaunches = new LaunchHub<{ readonly args: readonly string[]; readonly userAction?: UserAction }>({
  materialize: ({ args, userAction }) => (userAction === undefined ? { args, urls: [], files: [] } : { args, urls: [], files: [], userAction }),
  init() {
    const args = argv.slice(2);
    if (args.length > 0) winLaunches.enqueue({ args, userAction: {} });
  },
});

export const launches: typeof Contract.launches = opts => winLaunches.open(opts);

/** `name` as the name of a kernel object, other letters as their code units, so two Chinese names are two programs. */
function safeId(name: string): string {
  const encoded = name.replace(/[^A-Za-z0-9._ -]/g, unit => "~" + unit.charCodeAt(0).toString(16).padStart(4, "0"));
  // ~h cannot begin an escaped code unit. Hash the full encoding, including lone surrogates.
  return encoded.length <= 200 ? encoded : "~h" + toHex(digest("sha256", encoded));
}

const pause = (ms: number): Promise<void> => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/** False when it was not delivered by `deadline`, or at once when the pipe refuses this program. */
async function sendPipeMessage(pipeName: string, payload: string, allowForeground: boolean, deadline: number): Promise<boolean> {
  const bytes = new TextEncoder().encode(payload);
  if (bytes.length > 64 * 1024) throw new PlatformError("TOO_LARGE");
  const nameWide = wide(pipeName);
  let handle = 0n;
  for (;;) {
    handle = CreateFileW(nameWide, GENERIC_WRITE, 0, 0n, OPEN_EXISTING, 0, 0n);
    if (handle !== 0n && handle !== INVALID_HANDLE_VALUE) break;
    const err = lastError();
    // Busy with another launch, or not there: the primary instance is starting, or its thread makes the pipe anew for the next message.
    if ((err !== ERROR_PIPE_BUSY && err !== ERROR_FILE_NOT_FOUND) || Date.now() >= deadline) break;
    await pause(20);
  }
  if (handle === 0n || handle === INVALID_HANDLE_VALUE) return false;
  try {
    if (allowForeground) {
      const pidOut = new Uint8Array(4);
      if (GetNamedPipeServerProcessId(handle, pidOut) !== 0) {
        const pid = readU32(pidOut, 0);
        if (pid > 0) AllowSetForegroundWindow(pid);
      }
    }
    const written = new Uint8Array(4);
    const ok = WriteFile(handle, bytes, bytes.length, written, 0n) !== 0;
    FlushFileBuffers(handle);
    return ok && readU32(written, 0) === bytes.length;
  } finally {
    CloseHandle(handle);
  }
}

export function makeSingleInstance(appName: () => string): typeof Contract.singleInstance {
  return async (opts) => {
    const id = safeId(appName() + (opts?.scope === undefined ? "" : "\0" + opts.scope));
    const mutexName = "Local\\LithSingleInstance_" + id;
    // a pipe name is machine-wide, the mutex one sign-in session's
    const session = new Uint8Array(4);
    ProcessIdToSessionId(GetCurrentProcessId(), session);
    const pipeName = "\\\\.\\pipe\\LithSingleInstance_" + readU32(session, 0) + "_" + id;
    const mutex = CreateMutexW(0n, 1, wide(mutexName));
    if (mutex === 0n) {
      throw new PlatformError("INTERNAL", new Error("CreateMutexW failed: error " + String(lastError())));
    }
    const alreadyExists = lastError() === ERROR_ALREADY_EXISTS;
    if (alreadyExists) {
      CloseHandle(mutex);
      const args = opts?.args ?? argv.slice(2);
      if (!await sendPipeMessage(pipeName, JSON.stringify({ args }), true, Date.now() + LAUNCH_MS)) throw new PlatformError("INTERNAL", "activation delivery failed");
      return null;
    }

    const worker = new Worker(new URL("./windows-single-instance-thread.ts", import.meta.url), {
      workerData: { pipeName },
    });
    const ready = Promise.withResolvers<void>();
    const exited = Promise.withResolvers<void>();
    let gone = false;
    let closing: Promise<void> | null = null;
    const stop = (): Promise<void> => closing ??= (async () => {
      const deadline = Date.now() + STOP_MS;
      while (!gone && !await sendPipeMessage(pipeName, "__LITH_CLOSE__", false, deadline) && Date.now() < deadline) await pause(50);
      const late = setTimeout(exited.resolve, Math.max(0, deadline - Date.now()));
      await exited.promise;
      clearTimeout(late); // it would keep the program running
      if (!gone) {
        // Its thread did not hear of it, and may sit in a system call that nothing ends: neither close() nor the end of the program waits for it.
        void worker.terminate();
        worker.unref();
      }
      ReleaseMutex(mutex);
      CloseHandle(mutex);
    })();

    worker.on("message", (value: unknown) => {
      const msg = value as { type: string; error?: number; args?: string[] };
      if (msg.type === "ready") {
        if ((msg.error ?? 0) === 0) ready.resolve();
        else ready.reject(new PlatformError("INTERNAL", new Error("CreateNamedPipeW failed: error " + String(msg.error))));
      } else if (msg.type === "activation") {
        winLaunches.enqueue({ args: msg.args ?? [], userAction: {} });
      }
    });
    worker.on("error", (err: unknown) => { ready.reject(new PlatformError("INTERNAL", err)); }); // its exit follows
    worker.on("exit", () => {
      gone = true;
      ready.reject(new PlatformError("INTERNAL", new Error("single-instance listener exited prematurely")));
      exited.resolve();
    });

    try {
      await ready.promise;
    } catch (e) {
      ReleaseMutex(mutex);
      CloseHandle(mutex);
      throw e;
    }
    return {
      close: stop,
      [Symbol.asyncDispose]: stop,
    };
  };
}

export const revealFile: typeof Contract.revealFile = async (pathOrFile) => {
  if (typeof pathOrFile !== "string") {
    throw new PlatformError("UNSUPPORTED_OPTION", new Error("Windows revealFile requires a filesystem path"));
  }
  const initHr = CoInitializeEx(0n, COINIT_APARTMENTTHREADED);
  const shouldUninit = initHr === 0 || initHr === 1;
  try {
    const path = resolve(pathOrFile);
    if (!existsSync(path)) throw new PlatformError("UNSUPPORTED_OPTION", `no such file: ${path}`);
    const pidl = ILCreateFromPathW(wide(path));
    if (pidl === 0n) {
      throw new PlatformError("INTERNAL", new Error("ILCreateFromPathW failed for " + pathOrFile));
    }
    try {
      const hr = SHOpenFolderAndSelectItems(pidl, 0, 0n, 0);
      if (hr < 0) {
        throw new PlatformError("INTERNAL", new Error("SHOpenFolderAndSelectItems failed: HRESULT 0x" + (hr >>> 0).toString(16)));
      }
    } finally {
      ILFree(pidl);
    }
  } finally {
    if (shouldUninit) CoUninitialize();
  }
};

function readLocaleInfo(localeName: string, lctype: number): string {
  const buf = new Uint8Array(128 * 2);
  const n = GetLocaleInfoEx(wide(localeName), lctype, buf, 128);
  return n > 1 ? fromWide(buf, n - 1) : "";
}

function readLocale(): Contract.Locale {
  const nameBuf = new Uint8Array(85 * 2);
  const len = GetUserDefaultLocaleName(nameBuf, 85);
  const language = len > 1 ? fromWide(nameBuf, len - 1) : "en-US";
  const measure = readLocaleInfo(language, LOCALE_IMEASURE);
  const shortTime = readLocaleInfo(language, LOCALE_SSHORTTIME);
  const hour24 = shortTime.includes("H");
  let measurementSystem: Contract.Locale["measurementSystem"] = null;
  if (measure === "0") measurementSystem = "metric";
  else if (measure === "1") measurementSystem = language.toLowerCase().endsWith("-gb") ? "uk" : "us";
  let timeZone = "UTC";
  try {
    timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    timeZone = "UTC";
  }
  return { language, timeZone, hour24, measurementSystem };
}

export const locale: typeof Contract.locale = async () => readLocale();

const LOCALE_POLL_MS = 2000;

/** Asks every two seconds: WM_SETTINGCHANGE, which tells of a change, reaches only the windows and their thread. Begins with the first read. */
export const watchLocale: typeof Contract.watchLocale = opts => {
  let timer: ReturnType<typeof setInterval> | undefined;
  let last = "";
  const feed = latestFeed<Contract.Locale>(() => {
    clearInterval(timer);
  }, { signal: opts?.signal });
  const close = (): Promise<void> => feed.close();
  const check = (): void => {
    const now = readLocale(), key = JSON.stringify(now);
    if (key !== last) feed.push(now);
    last = key;
  };
  return {
    close, [Symbol.asyncDispose]: close,
    [Symbol.asyncIterator]: () => ({
      next: () => {
        if (timer === undefined && !feed.closed) {
          check();
          timer = setInterval(check, LOCALE_POLL_MS);
        }
        return feed.next();
      },
      return: () => feed.return(),
    }),
  };
};

export const setBadge: typeof Contract.setBadge = async () => {
  throw new PlatformError("NOT_IMPLEMENTED", new Error("the taskbar badge"));
};
