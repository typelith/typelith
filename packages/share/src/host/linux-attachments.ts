import { eachChunk, PlatformError } from "@lapisui/capability-types";
import { mkdtemp, open, rm } from "lith:fs";
import { env } from "lith:process";
import type { SharePayload } from "../contract.d.ts";

export function validFiles(payload: SharePayload): boolean {
  return (payload.files ?? []).every(f => f.name !== "" && f.name !== "." && f.name !== ".." && !/[\/\0]/.test(f.name));
}

// The portal translates the descriptors to file URIs. The MUA opens them asynchronously, so submitted
// files must survive the portal reply. Keep them under the private login runtime directory until logout.
export class Attachments {
  readonly paths: string[] = [];
  private dirs: string[] = [];
  async stage(payload: SharePayload): Promise<void> {
    for (const file of payload.files ?? []) {
      const root = env["XDG_RUNTIME_DIR"];
      if (!root) throw new PlatformError("UNSUPPORTED_OS", "no session runtime directory");
      const dir = await mkdtemp(root + "/lapis-email-");
      this.dirs.push(dir);
      const path = dir + "/" + file.name;
      await using handle = await open(path, "w");
      await eachChunk(file instanceof Blob ? file.stream() : await file.openStream(), async chunk => { await handle.write(chunk); });
      this.paths.push(path);
    }
  }
  submitted(): void { this.dirs = []; }
  async close(): Promise<void> {
    for (const dir of this.dirs) await rm(dir, { recursive: true, force: true });
    this.dirs = [];
  }
}
