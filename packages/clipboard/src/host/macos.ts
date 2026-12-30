// macOS: the general pasteboard, through the same functions of the Lapis host as on Linux (crates/lapis-host native/clipboard_macos.m).
// `sensitive` adds org.nspasteboard.ConcealedType, which clipboard managers follow. `localOnly` is UNSUPPORTED_OPTION: Universal
// Clipboard hands the content to the user's other devices, and the host has no way yet to keep it here.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import * as session from "./linux.js";

export { clear, has, readHtml, readImagePng, readText } from "./linux.js";

function stays(opts: Contract.ClipboardWriteOptions | undefined): void {
  if (opts?.localOnly === true) throw new PlatformError("UNSUPPORTED_OPTION");
}
export const writeText: typeof Contract.writeText = async (text, opts) => { stays(opts); return session.writeText(text, opts); };
export const write: typeof Contract.write = async (content, opts) => { stays(opts); return session.write(content, opts); };
