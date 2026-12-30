import { PlatformError } from "@lapisui/capability-types";

export async function notices(): Promise<string> {
  // The Vite plugin's licenses.txt lies at the root of the site
  const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
  const response = await fetch(base + "licenses.txt");
  const text = response.ok ? await response.text() : undefined;
  // A development server, or a site without the file, may answer with its page
  if (text === undefined || (text !== "" && !text.startsWith("==== ")))
    throw new PlatformError("BUNDLE_REQUIRED", "there is no licenses.txt: the Vite plugin of lapis-compiler writes it when it builds the site");
  return text;
}
