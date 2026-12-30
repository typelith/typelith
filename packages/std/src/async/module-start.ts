// The entry module with a top-level await, and what happens when the program runs out of work before it has finished.
import { const as abi, bytes, str } from "lith:internal:core";
import { hostExit, hostWrite, portBind, stringEncodeUtf8 } from "lith:internal:runtime";
import { __entrySettled, __startEntry, type __AsyncCo } from "./promise.js";

/** Ends the program with 13, as Node does, when nothing is left that could settle the promise of the entry module. */
function checkEntry(): void {
  if (__entrySettled()) return;
  const text = "Warning: Detected unsettled top-level await\n";
  const data = bytes.alloc(str.len(text));
  stringEncodeUtf8(text, data, 0, str.len(text));
  hostWrite(2, data, str.len(text));
  hostExit(13);
}

/** Calls `f` once instead, before the program ends because nothing is left to do; null takes it back. */
export function onIdle(f: (() => void) | null): void {
  portBind(abi.IDLE_PORT, f ?? checkEntry, 0);
}

export function __rt_moduleStart(step: (co: __AsyncCo, mode: number, value: unknown) => void): void {
  if (!__startEntry(step)) onIdle(null);
}
