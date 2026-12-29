// Linux: the window itself (crates/lapis-host/src/linux) sets the title and asks the desktop to bring it to the front.
import type * as Contract from "../contract.d.ts";
import { activate, mounted } from "./lifecycle.js";
import { appWindow } from "./native.js";
export { openWindow, asDesktopWindow } from "./lifecycle.js";

export function currentWindow(): Contract.AppWindow {
  const window = mounted();
  return appWindow(window, after => activate(window, after));
}
currentWindow satisfies typeof Contract.currentWindow;
