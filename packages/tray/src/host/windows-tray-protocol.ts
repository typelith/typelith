// The messages between @lapisui/tray's main thread and an icon's thread (windows-tray-thread.ts).
import type { ScreenRect, TrayMenuItem } from "../contract.d.ts";

/** What an icon shows. `icon`: the PNG bytes (an icon resource image, CreateIconFromResourceEx). */
export interface TrayThreadData {
  icon: Uint8Array;
  tooltip: string;
  menu: readonly TrayMenuItem[];
  menuOnLeftClick: boolean;
}

/**
 * ready: error = the Win32 error of starting (0: the icon is in the notification area), hwnd = its window (decimal);
 * click / double-click: button and bounds; menu-item: id; restored: the icon was added again after TaskbarCreated;
 * updated: error = the Win32 error of a WM_UPDATE; closed: the icon is gone (or never came), and the thread waits for the next TrayThreadData.
 */
export interface TrayReply {
  type: "ready" | "click" | "double-click" | "menu-item" | "restored" | "updated" | "closed";
  id: string;
  button: "left" | "right" | "middle";
  bounds: ScreenRect | null;
  error: number;
  hwnd: string;
}

/**
 * WM_APP + 2: wParam bytes at lParam are an `encodeUpdate`. The icon's thread sits in GetMessageW, which a worker message does not
 * wake; the sender keeps the block until the "updated" reply.
 */
export const WM_UPDATE = 0x8002;

/** The length of the JSON part (u32 little-endian), the JSON part, the icon's bytes; no icon bytes: the icon stays. */
export function encodeUpdate(change: Partial<TrayThreadData>): Uint8Array {
  const { icon, ...rest } = change;
  const json = new TextEncoder().encode(JSON.stringify(rest));
  const out = new Uint8Array(4 + json.length + (icon?.length ?? 0));
  new DataView(out.buffer).setUint32(0, json.length, true);
  out.set(json, 4);
  if (icon !== undefined) out.set(icon, 4 + json.length);
  return out;
}

/** A copy: `bytes` may be freed afterwards. */
export function decodeUpdate(bytes: Uint8Array): Partial<TrayThreadData> {
  const end = 4 + new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
  const change = JSON.parse(new TextDecoder().decode(bytes.subarray(4, end))) as Partial<Omit<TrayThreadData, "icon">>;
  return bytes.length > end ? { ...change, icon: bytes.slice(end) } : change;
}
