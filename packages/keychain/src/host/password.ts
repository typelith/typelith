import { PlatformError, type Bytes } from "@lapisui/capability-types";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export async function withPassword(password: string, write: (bytes: Uint8Array) => Promise<void>): Promise<void> {
  const bytes = encoder.encode(password);
  try { await write(bytes); } finally { bytes.fill(0); }
}

export function passwordOf(bytes: Bytes | null): string | null {
  if (bytes === null) return null;
  try { return decoder.decode(bytes); }
  catch { throw new PlatformError("CORRUPT"); }
  finally { bytes.fill(0); }
}
