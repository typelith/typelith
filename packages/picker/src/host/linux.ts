// Linux: org.freedesktop.portal.FileChooser through xdg-desktop-portal. The class comes from ../gen/linux.gen.ts
// (`lith bindgen dbus` of bindgen/linux/org.freedesktop.portal.FileChooser.xml); the dialog is the
// desktop's own (the portal backend), so the app needs no file-system permission and a sandboxed app gets document-portal paths.
import { dbus } from "lith:ffi";
import type * as Contract from "../contract.ts";
import { ask, chosenPaths, flag, text, type Options } from "./linux-portal.js";
import { posixPicker } from "./posix-picker.js";

/** A FileType as the portal's `filters` entry `(sa(us))`: a name and (0, glob) / (1, content type) rules. */
function filterOf(type: Contract.FileType): [string, [number, string][]] {
  const rules: [number, string][] = [];
  const names: string[] = [];
  for (const mime in type.accept) {
    const extensions = type.accept[mime] ?? [];
    names.push(mime);
    rules.push([1, mime]);
    for (const ext of extensions) {
      names.push(ext);
      rules.push([0, ext.startsWith(".") ? `*${ext}` : ext.includes("*") ? ext : `*.${ext}`]);
    }
  }
  return [type.description ?? names.join(", "), rules];
}

function filters(types: readonly Contract.FileType[] | undefined, options: Options): void {
  if (types === undefined || types.length === 0) return;
  options.set("filters", dbus.variant("a(sa(us))", types.map(filterOf)));
}

const picker = posixPicker(async request => {
  const options: Options = new Map([["modal", flag(true)]]);
  if (request.kind === "files") options.set("multiple", flag(request.multiple));
  if (request.kind === "directory") options.set("directory", flag(true));
  if (request.suggestedName !== undefined) options.set("current_name", text(request.suggestedName));
  filters(request.types, options);
  const outcome = await ask(request.kind === "save" ? "save" : "open", request.title, options);
  return outcome.response === 0 ? chosenPaths(outcome) : [];
});

export const openFile = picker.openFile;
export const openFiles = picker.openFiles;
export const openDirectory = picker.openDirectory;
export const saveFile = picker.saveFile;
export const exportFile = picker.exportFile;
export const pickMedia = picker.pickMedia;
