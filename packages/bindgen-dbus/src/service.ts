import { basename } from "lith:path";
import { env, execPath } from "lith:process";

/** The application id a sandbox gives, or null. */
export function sandboxId(): string | null {
  return env["FLATPAK_ID"] || env["SNAP_INSTANCE_NAME"] || env["SNAP_NAME"] || null;
}

/** The program's own name: what tells its notifications and its tray icon from those of other programs, and the application id of its
 *  windows (lapis-host). An installed program has a .desktop file of this name. */
export const programName = (): string => basename(execPath);

/** For an export the bus dropped (`ExportHandler.ended`): runs `publish` until it succeeds or `stopped`, once a second for ten minutes.
 *  A bus that was restarted is back within seconds; one that is gone for good (the end of the session) must not keep the program alive. */
export async function republish(what: string, publish: () => Promise<void>, stopped: () => boolean): Promise<void> {
  let failure: unknown;
  for (let tries = 0; tries < 600; tries++) {
    await new Promise<void>(resolve => { setTimeout(resolve, 1000); });
    if (stopped()) return;
    try {
      return await publish();
    } catch (error) {
      failure = error;
    }
  }
  console.error(`${what}: the session bus did not come back: ${String(failure)}`);
}
