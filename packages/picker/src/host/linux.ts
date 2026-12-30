// Linux: org.freedesktop.portal.FileChooser through xdg-desktop-portal. The proxies come from ../gen/linux.gen.ts
// (`lith bindgen dbus` of bindgen/linux/org.freedesktop.portal.FileChooser.xml) and run through @typelith/bindgen-dbus; the dialog is the
// desktop's own (the portal backend), so the app needs no file-system permission and a sandboxed app gets document-portal paths.
import type * as Contract from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import type { DBusValue } from "../gen/linux.gen.js";
import { ask, chosenPaths, flag, text, type Options } from "./linux-portal.js";
import { UNKNOWN_TYPE, baseName, pickedDirectory, pickedFile, selection } from "./linux-files.js";
import { exportTo, savedFile } from "./saved-file.js";

/** A FileType as the portal's `filters` entry `(sa(us))`: a name and (0, glob) / (1, content type) rules. */
function filterOf(type: Contract.FileType): DBusValue {
  const rules: DBusValue[] = [];
  const names: string[] = [];
  for (const mime in type.accept) {
    const extensions = type.accept[mime] ?? [];
    names.push(mime);
    rules.push({ kind: "struct", fields: [{ kind: "uint32", value: 1 }, text(mime)] });
    for (const ext of extensions) {
      names.push(ext);
      rules.push({ kind: "struct", fields: [{ kind: "uint32", value: 0 }, text(ext.startsWith(".") ? `*${ext}` : ext.includes("*") ? ext : `*.${ext}`)] });
    }
  }
  return { kind: "struct", fields: [text(type.description ?? names.join(", ")), { kind: "array", signature: "(us)", items: rules }] };
}

function filters(types: readonly Contract.FileType[] | undefined, options: Options): void {
  if (types === undefined || types.length === 0) return;
  options.set("filters", { kind: "array", signature: "(sa(us))", items: types.map(filterOf) });
}

async function files(title: string, options: Options): Promise<Contract.FileSelection> {
  const outcome = await ask("open", title, options);
  if (outcome.response !== 0) return selection([]);
  const picked: Contract.PickedFile[] = [];
  try {
    for (const path of chosenPaths(outcome)) picked.push(await pickedFile(path));
  } catch (error) {
    await selection(picked).close();
    throw error;
  }
  return selection(picked);
}

export async function openFiles(opts: Contract.OpenOptions = {}): Promise<Contract.FileSelection> {
  const options: Options = new Map([["multiple", flag(opts.multiple ?? false)], ["modal", flag(true)]]);
  filters(opts.types, options);
  return files("Open", options);
}
openFiles satisfies typeof Contract.openFiles;

export async function openDirectory(opts?: { mode?: "read" | "readwrite" }): Promise<Contract.PickedDirectory | null> {
  // The portal has no read / readwrite distinction; the one asked for is kept here, as on the platforms that have it.
  const outcome = await ask("open", "Open Folder", new Map([["directory", flag(true)], ["modal", flag(true)]]));
  const [path] = outcome.response === 0 ? chosenPaths(outcome) : [];
  return path === undefined ? null : pickedDirectory(path, opts?.mode === "readwrite");
}
openDirectory satisfies typeof Contract.openDirectory;

export async function saveFile(opts: Contract.SaveOptions = {}): Promise<Contract.SavedFile | null> {
  const options: Options = new Map([["modal", flag(true)]]);
  if (opts.suggestedName !== undefined) options.set("current_name", text(opts.suggestedName));
  filters(opts.types, options);
  const outcome = await ask("save", "Save", options);
  const [path] = outcome.response === 0 ? chosenPaths(outcome) : [];
  return path === undefined ? null : savedFile(path, baseName(path));
}
saveFile satisfies typeof Contract.saveFile;

export async function exportFile(source: Contract.Input, opts: Contract.SaveOptions = {}) {
  const suggestedName = opts.suggestedName ?? (source as { readonly name?: string }).name ?? "download";
  const saved = await saveFile({ ...opts, suggestedName });
  return saved === null ? "cancelled" as const : exportTo(saved, source);
}
exportFile satisfies typeof Contract.exportFile;

export async function pickMedia(opts: Contract.MediaOptions = {}): Promise<Contract.FileSelection> {
  const max = opts.maxItems ?? 1;
  const types = opts.mediaTypes ?? ["image", "video"];
  if (!Number.isSafeInteger(max) || max < 1 || types.length === 0) throw new PlatformError("UNSUPPORTED_OPTION");
  const options: Options = new Map([["multiple", flag(max > 1)], ["modal", flag(true)]]);
  const accept: Record<string, string[]> = {};
  for (const kind of types) accept[`${kind}/*`] = [];
  filters([{ description: types.join(", "), accept }], options);
  const result = await files("Choose Media", options);
  // The chooser has filtered by what the files are; an extension that this package does not know is no reason to refuse them.
  const wrong = (f: Contract.PickedFile): boolean => f.mimeType !== UNKNOWN_TYPE && !types.some(t => f.mimeType.startsWith(`${t}/`));
  if (result.files.length > max || result.files.some(wrong)) {
    await result.close();
    throw new PlatformError("UNSUPPORTED_OPTION");
  }
  return result;
}
pickMedia satisfies typeof Contract.pickMedia;

