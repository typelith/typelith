import type { Source } from "@lapisui/capability-types";
import { PlatformError } from "@lapisui/capability-types";

const PNG = [0x89, 0x50, 0x4e, 0x47];

/** The bytes of a notice's icon. */
export async function iconBytes(icon: Source): Promise<Uint8Array> {
  const bytes = new Uint8Array(await new Response(await icon.openStream()).arrayBuffer());
  if (PNG.some((byte, i) => bytes[i] !== byte)) throw new PlatformError("UNSUPPORTED_OPTION", `the icon ${icon.name} is not a PNG`);
  return bytes;
}
