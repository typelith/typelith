import type * as Contract from "../contract.d.ts";
import { fail, mounted } from "./lifecycle.js";
import { appWindow } from "./native.js";

export function currentWindow(): Contract.AppWindow {
  return appWindow(mounted(), async () => fail());
}
currentWindow satisfies typeof Contract.currentWindow;
