// What the sources of Lapis need before a native build from the checkout.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
export async function prepareStyles() {
  if (!existsSync(join(root, "packages/lapis/src/generated/style-fields.ts"))) {
    const { generateStyleFields } = await import("./gen-style-fields.mjs");
    await generateStyleFields();
  }
}
