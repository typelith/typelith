// The Linux portal and the macOS panels both return local file URLs.
import type * as Contract from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { basename, fileURLToPath } from "lith:path";
import { UNKNOWN_TYPE, pickedDirectory, pickedFile } from "./posix-files.js";
import { selection } from "./desktop-file.js";
import { exportTo, savedFile } from "./saved-file.js";

export function localPath(url: string): string {
  try {
    return fileURLToPath(url);
  } catch (error) {
    throw new PlatformError("UNSUPPORTED_OPTION", error);
  }
}

export interface Request {
  kind: "files" | "directory" | "save";
  title: string;
  multiple: boolean;
  types?: Contract.FileType[] | undefined;
  suggestedName?: string | undefined;
}

/** An empty answer means the user cancelled. */
export function posixPicker(choose: (request: Request) => Promise<readonly string[]>) {
  async function answer(request: Request, max = 1): Promise<readonly string[]> {
    const paths = await choose(request);
    if (paths.length > max) throw new PlatformError("UNSUPPORTED_OPTION", "too many items selected");
    return paths;
  }

  async function files(request: Request, max: number): Promise<Contract.FileSelection | null> {
    const paths = await answer(request, max);
    if (paths.length === 0) return null;
    const picked: Contract.PickedFile[] = [];
    try {
      for (const path of paths) picked.push(await pickedFile(path));
    } catch (error) {
      await selection(picked).close();
      throw error;
    }
    return selection(picked);
  }

  const openFile: typeof Contract.openFile = async (opts = {}) => {
    const [path] = await answer({ kind: "files", title: "Open", multiple: false, types: opts.types }, 1);
    return path === undefined ? null : pickedFile(path);
  };

  const openFiles: typeof Contract.openFiles = async (opts = {}) =>
    files({ kind: "files", title: "Open", multiple: true, types: opts.types }, Infinity);

  const openDirectory: typeof Contract.openDirectory = async opts => {
    const [path] = await answer({ kind: "directory", title: "Open Folder", multiple: false });
    return path === undefined ? null : pickedDirectory(path, opts?.mode === "readwrite");
  };

  const saveFile: typeof Contract.saveFile = async (opts = {}) => {
    const [path] = await answer({ kind: "save", title: "Save", multiple: false, types: opts.types, suggestedName: opts.suggestedName });
    return path === undefined ? null : savedFile(path, basename(path));
  };

  const exportFile: typeof Contract.exportFile = async (source, opts = {}) => {
    const suggestedName = opts.suggestedName ?? (source as { readonly name?: string }).name ?? "download";
    const saved = await saveFile({ ...opts, suggestedName });
    return saved === null ? null : exportTo(saved, source);
  };

  const pickMedia: typeof Contract.pickMedia = async (opts = {}) => {
    const max = opts.maxItems ?? 1;
    const types = opts.mediaTypes ?? ["image", "video"];
    if (!Number.isSafeInteger(max) || max < 1 || types.length === 0) throw new PlatformError("UNSUPPORTED_OPTION");
    const accept: Record<string, string[]> = {};
    for (const kind of types) accept[`${kind}/*`] = [];
    const result = await files({ kind: "files", title: "Choose Media", multiple: max > 1, types: [{ description: types.join(", "), accept }] }, max);
    if (result === null) return null;
    // The chooser knows more types than the extension table. Only a known mismatch disproves its answer.
    if (result.files.some(f => f.mimeType !== UNKNOWN_TYPE && !types.some(t => f.mimeType.startsWith(`${t}/`)))) {
      await result.close();
      throw new PlatformError("UNSUPPORTED_OPTION");
    }
    return result;
  };
  return { openFile, openFiles, openDirectory, saveFile, exportFile, pickMedia };
}
