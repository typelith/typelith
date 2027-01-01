import { currentLifecycle } from "@lapisui/core/window-runtime";
import { PlatformError } from "@lapisui/capability-types";
import { swiftTransport } from "@typelith/bindgen-darwin";
import * as AppKit from "../gen/macos.gen.js";
import * as Cancellation from "../gen/macos-PanelCancellation.gen.js";
import { accepted, filterTypes } from "./macos-map.js";
import { localPath, posixPicker, type Request } from "./posix-picker.js";

AppKit.installTransport(swiftTransport("AppKit"));
Cancellation.installTransport(swiftTransport("PanelCancellation"));

/** The panel retains the types it is given. Keep even the discarded candidates until the filter is complete. */
export async function withContentTypes<T>(types: Request["types"], use: (allowed: AppKit.UTType[]) => Promise<T>): Promise<T> {
  const UT = AppKit.UTType;
  await using data = UT.data();
  const owned: AppKit.UTType[] = [];
  try {
    const matches = filterTypes(types, (tag, value) => {
      const type = tag === "mime" ? UT.initMimeTypeConformingTo(value, data)
        : tag === "extension" ? UT.initFilenameExtensionConformingTo(value, data)
        : tag === "image" ? UT.image() : tag === "movie" ? UT.movie() : tag === "audio" ? UT.audio() : UT.text();
      if (type === undefined) return undefined;
      owned.push(type);
      return tag === "mime" && !type.isDeclared() ? undefined : type;
    });
    const unique = new Map<string, AppKit.UTType>();
    for (const type of matches) unique.set(type.identifier(), type);
    return await use([...unique.values()]);
  } finally {
    for (const type of owned) await type.close();
  }
}

async function present(panel: AppKit.NSSavePanel, owner: AppKit.NSWindow | undefined, signal: AbortSignal | undefined,
  urls: () => Promise<readonly string[]>): Promise<string[]> {
  if (signal?.aborted) return [];
  let cancellation: Promise<void> | undefined;
  // The extension borrows the AppKit handle until cancellation settles.
  const cancel = (): void => { cancellation = new Cancellation.NSSavePanel(panel.handle).cancel(); };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    // A program without windows has a CFRunLoop but no AppKit event pump. runModal supplies one.
    const result = owner === undefined ? await panel.runModal() : await panel.beginSheetModal(owner);
    if (signal?.aborted || !accepted(result.rawValue)) return [];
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
async function ownerWindow(app: AppKit.NSApplication): Promise<AppKit.NSWindow | undefined> {
  const candidates: AppKit.NSWindow[] = [];
  let owner: AppKit.NSWindow | undefined;
  try {
    const main = await app.mainWindow() ?? await app.keyWindow();
    if (main) {
      candidates.push(main);
      if (await main.isVisible()) owner = main;
    }
    if (!owner) {
      const windows = await app.windows();
      candidates.push(...windows);
      for (const window of windows) {
        if (await window.canBecomeMain() && await window.isVisible()) { owner = window; break; }
      }
    }
    return owner;
  } finally {
    for (const window of candidates) if (window !== owner) await window.close();
  }
}

export async function choose(request: Request, signal: AbortSignal | undefined): Promise<string[]> {
  if (signal?.aborted) return [];
  try {
    await using app = await AppKit.NSApplication.shared();
    const owner = await ownerWindow(app);
    try {
      if (request.kind === "save") {
        await using panel = await AppKit.NSSavePanel.init();
        if (request.suggestedName !== undefined) await panel.setNameFieldStringValue(request.suggestedName);
        await withContentTypes(request.types, types => panel.setAllowedContentTypes(types));
        return await present(panel, owner, signal, async () => {
          const url = await panel.url();
          return url === undefined ? [] : [url];
        });
      }
      await using panel = await AppKit.NSOpenPanel.init();
      await panel.setCanChooseDirectories(request.kind === "directory");
      await panel.setCanChooseFiles(request.kind === "files");
      await panel.setAllowsMultipleSelection(request.multiple);
      // NSOpenPanel inherits NSSavePanel. Only the original wrapper owns the handle.
      const base = new AppKit.NSSavePanel(panel.handle);
      await withContentTypes(request.types, types => base.setAllowedContentTypes(types));
      return await present(base, owner, signal, () => panel.urls());
    } finally {
      await owner?.close();
    }
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PlatformError("INTERNAL", error);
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
