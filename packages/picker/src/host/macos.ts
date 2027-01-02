import { currentLifecycle } from "@lapisui/core/window-runtime";
import { PlatformError } from "@lapisui/capability-types";
import { objcError } from "@lapisui/capability-types/objc";
import * as AppKit from "../gen/macos.gen.js";
import { accepted, filterTypes } from "./macos-map.js";
import { localPath, posixPicker, type Request } from "./posix-picker.js";

/** The panel retains the types it is given. Keep even the discarded candidates until the filter is complete. */
export async function withContentTypes<T>(types: Request["types"], use: (allowed: AppKit.UTType[]) => Promise<T>): Promise<T> {
  const UT = AppKit.UTType;
  using data = UT.typeWithIdentifier("public.data");
  if (data === null) throw new PlatformError("INTERNAL", "missing UTType public.data");
  const owned: AppKit.UTType[] = [];
  try {
    const matches = filterTypes(types, (tag, value) => {
      const type = tag === "mime" ? UT.typeWithMIMETypeConformingToType(value, data)
        : tag === "extension" ? UT.typeWithFilenameExtensionConformingToType(value, data)
        : UT.typeWithIdentifier(tag === "image" ? "public.image" : tag === "movie" ? "public.movie" : tag === "audio" ? "public.audio" : "public.text");
      if (type === null) return undefined;
      owned.push(type);
      return tag === "mime" && !type.declared ? undefined : type;
    });
    const unique = new Map<string, AppKit.UTType>();
    for (const type of matches) unique.set(type.identifier, type);
    return await use([...unique.values()]);
  } finally {
    for (const type of owned) type.close();
  }
}

type Panel = AppKit.NSSavePanel | AppKit.NSOpenPanel;

async function present(panel: Panel, owner: AppKit.NSWindow | null, signal: AbortSignal | undefined,
  urls: () => Promise<readonly string[]>): Promise<string[]> {
  if (signal?.aborted) return [];
  let cancellation: Promise<void> | undefined;
  const cancel = (): void => { cancellation = panel.cancel(null); };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    // A program without windows has a CFRunLoop but no AppKit event pump. runModal supplies one.
    const result = owner === null
      ? await panel.runModal()
      : await new Promise<bigint>((resolve, reject) => {
          panel.beginSheetModalForWindowCompletionHandler(owner, resolve).catch(reject);
        });
    if (signal?.aborted || !accepted(result)) return [];
    const picked = await urls();
    if (picked.length === 0) throw new PlatformError("INTERNAL", "the panel supplied no URLs");
    return picked.map(localPath);
  } finally {
    signal?.removeEventListener("abort", cancel);
    await cancellation;
  }
}

/** While the app is inactive, even a visible document window may be neither main nor key.
 * Lapis supplies its closing signal on macOS, but only AppKit supplies the NSWindow. */
async function ownerWindow(app: AppKit.NSApplication): Promise<AppKit.NSWindow | null> {
  const candidates: AppKit.NSWindow[] = [];
  let owner: AppKit.NSWindow | null = null;
  try {
    const main = await app.getMainWindow() ?? await app.getKeyWindow();
    if (main !== null) {
      candidates.push(main);
      if (await main.getVisible()) owner = main;
    }
    if (owner === null) {
      const windows = await app.getWindows();
      candidates.push(...windows);
      for (const window of windows) {
        if (await window.getCanBecomeMainWindow() && await window.getVisible()) { owner = window; break; }
      }
    }
    return owner;
  } finally {
    for (const window of candidates) if (window !== owner) window.close();
  }
}

export async function choose(request: Request, signal: AbortSignal | undefined): Promise<string[]> {
  if (signal?.aborted) return [];
  try {
    using app = await AppKit.NSApplication.getSharedApplication();
    using owner = await ownerWindow(app);
    if (request.kind === "save") {
      using panel = await AppKit.NSSavePanel.savePanel();
      if (request.suggestedName !== undefined) await panel.setNameFieldStringValue(request.suggestedName);
      await withContentTypes(request.types, types => panel.setAllowedContentTypes(types));
      return await present(panel, owner, signal, async () => {
        using url = await panel.getURL();
        const href = url?.absoluteString ?? null;
        return href === null ? [] : [href];
      });
    }
    using panel = await AppKit.NSOpenPanel.openPanel();
    await panel.setCanChooseDirectories(request.kind === "directory");
    await panel.setCanChooseFiles(request.kind === "files");
    await panel.setAllowsMultipleSelection(request.multiple);
    await withContentTypes(request.types, types => panel.setAllowedContentTypes(types));
    return await present(panel, owner, signal, async () => {
      const list = await panel.getURLs();
      try {
        return list.map(url => url.absoluteString).filter((s): s is string => s !== null);
      } finally {
        for (const url of list) url.close();
      }
    });
  } catch (error) {
    throw objcError(error);
  }
}

const picker = posixPicker(request => {
  const window = currentLifecycle();
  return choose(request, window?.mounted ? window.closing : undefined);
});

export const openFiles = picker.openFiles;
export const openDirectory = picker.openDirectory;
export const saveFile = picker.saveFile;
export const exportFile = picker.exportFile;
export const pickMedia = picker.pickMedia;
