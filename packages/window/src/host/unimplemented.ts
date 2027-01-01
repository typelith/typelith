import type * as Contract from "../contract.d.ts";
import { mounted } from "./lifecycle.js";
import { appWindow, fail } from "./native.js";

export function currentWindow(): Contract.AppWindow {
  return appWindow(mounted(), async () => fail());
}
currentWindow satisfies typeof Contract.currentWindow;
