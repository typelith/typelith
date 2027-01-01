// Linux: org.freedesktop.portal.FileChooser through xdg-desktop-portal. The proxies come from ../gen/linux.gen.ts
// (`lith bindgen dbus` of bindgen/linux/org.freedesktop.portal.FileChooser.xml) and run through @typelith/bindgen-dbus; the dialog is the
// desktop's own (the portal backend), so the app needs no file-system permission and a sandboxed app gets document-portal paths.
import type * as Contract from "../contract.ts";
import type { DBusValue } from "../gen/linux.gen.js";
import { ask, chosenPaths, flag, text, type Options } from "./linux-portal.js";
import { posixPicker } from "./posix-picker.js";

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

const picker = posixPicker(async request => {
  const options: Options = new Map([["modal", flag(true)]]);
  if (request.kind === "files") options.set("multiple", flag(request.multiple));
  if (request.kind === "directory") options.set("directory", flag(true));
  if (request.suggestedName !== undefined) options.set("current_name", text(request.suggestedName));
  filters(request.types, options);
  const outcome = await ask(request.kind === "save" ? "save" : "open", request.title, options);
  return outcome.response === 0 ? chosenPaths(outcome) : [];
});

export const openFiles = picker.openFiles;
export const openDirectory = picker.openDirectory;
export const saveFile = picker.saveFile;
export const exportFile = picker.exportFile;
export const pickMedia = picker.pickMedia;
