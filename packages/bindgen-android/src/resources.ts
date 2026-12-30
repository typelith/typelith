import { PlatformError } from "@typelith/bindgen-runtime/transport";

type RequestPermissions = (names: readonly string[], done: () => void) => boolean;

// Android shows one permission dialog at a time and cancels a request made while another one is open.
let turn: Promise<void> = Promise.resolve();

export function requestRuntimePermissions(request: RequestPermissions, names: readonly string[], action: string): Promise<void> {
  const asked = turn.then(() => new Promise<void>((resolve, reject) => {
    if (!request(names, () => resolve()))
      reject(new PlatformError("INTERNAL", "no foreground Activity to " + action));
  }));
  turn = asked.catch(() => {});
  return asked;
}

/** Asks for the runtime permissions in `names` that are not granted yet; rejects with PERMISSION_DENIED unless all of them are. */
export async function ensurePermissions(app: { checkSelfPermission(name: string): number }, request: RequestPermissions, names: readonly string[], action: string): Promise<void> {
  const missing = (): string | undefined => names.find(name => app.checkSelfPermission(name) !== 0);
  if (missing() === undefined) return;
  await requestRuntimePermissions(request, names, action);
  const denied = missing();
  if (denied !== undefined) throw new PlatformError("PERMISSION_DENIED", `the user did not grant ${denied}, needed to ${action}`);
}

export function unescapeTsvField(s: string): string | null {
  if (s === "\\0") return null;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "\\" && i + 1 < s.length) {
      const n = s[++i]!;
      out += n === "t" ? "\t" : n === "n" ? "\n" : n === "r" ? "\r" : n;
    } else {
      out += c;
    }
  }
  return out;
}
