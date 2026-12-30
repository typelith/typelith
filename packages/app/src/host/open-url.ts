// Which URLs openUrl hands to the system: all but those below, the same on every platform.
import { PlatformError } from "@lapisui/capability-types";

const REFUSED: readonly string[] = [
  // files and other applications' documents
  "file", "content", "filesystem",
  // code or a document inside the URL, and browser pages that show another URL
  "javascript", "vbscript", "data", "blob", "about", "view-source",
  // Android: an Intent that names any component and extras
  "intent", "android-app",
  // Windows: Explorer locations and handlers that run what the URL says; "url:" is a prefix ShellExecuteW drops
  "shell", "search", "search-ms", "ms-msdt", "ms-officecmd", "url",
];

/** `url` as the system gets it. The checked scheme is the parsed one, so letter case, leading blanks and control characters are gone. */
export function checkUrl(url: string): string {
  if (!URL.canParse(url)) throw new PlatformError("UNSUPPORTED_OPTION", "openUrl: not an absolute URL");
  const target = new URL(url);
  const scheme = target.protocol.slice(0, -1);
  // one letter is a Windows drive
  if (scheme.length < 2 || REFUSED.includes(scheme)) throw new PlatformError("UNSUPPORTED_OPTION", `openUrl: ${scheme}: URLs are not opened`);
  return target.href;
}
