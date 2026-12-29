// The messages between @lapisui/shortcut's main thread and its hotkey thread (windows-hotkey-thread.ts).
export const WM_HOTKEY = 0x0312;
/** WM_APP + 1: register hotkey wParam = id, lParam = modifiers | vk << 16. */
export const WM_LITH_REGISTER = 0x8001;
/** WM_APP + 2: unregister hotkey wParam = id. */
export const WM_LITH_UNREGISTER = 0x8002;
export const WM_QUIT = 0x0012;

/** ready: id = the thread id; registered: error = GetLastError of RegisterHotKey (0 on success); pressed: WM_HOTKEY. */
export interface HotkeyReply {
  type: "ready" | "registered" | "unregistered" | "pressed" | "failed";
  id: number;
  error: number;
}
