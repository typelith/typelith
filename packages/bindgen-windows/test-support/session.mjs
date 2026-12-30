import { after } from "node:test";
import { windowsConsole } from "../../../tools/platform-env/windows-console.mjs";

export function consoleSession() {
  const session = windowsConsole();
  after(() => session.dispose());
  return session;
}
