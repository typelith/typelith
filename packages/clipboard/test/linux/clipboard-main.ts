// @lapisui/clipboard on Linux, end to end (test/linux.test.mjs builds this with `lith build` against the Lapis host archive, dev and
// release, and drives it over stdin while xclip / wl-copy / wl-paste read and write the same clipboard from outside). One command
// per input line, one `ok ...` / `err <code>` line per answer; the process must stay alive while the test inspects the clipboard
// (a selection lives and dies with its owner on X11 and Wayland alike).
import * as clipboard from "@lapisui/clipboard";
import { PlatformError } from "@lapisui/clipboard";
import * as process from "lith:process";

const text = new TextDecoder();

/** The same bytes the test generates: i * 31 mod 251. */
function pattern(n: number): Uint8Array {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31) % 251;
  return b;
}
function sum(b: Uint8Array | null): string {
  if (b === null) return "null";
  let h = 0;
  for (let i = 0; i < b.length; i++) h = (h * 31 + b[i]!) >>> 0;
  return `${b.length}:${h}`;
}

async function run(line: string): Promise<string> {
  const space = line.indexOf(" ");
  const cmd = space < 0 ? line : line.slice(0, space);
  const arg = space < 0 ? "" : line.slice(space + 1);
  switch (cmd) {
    case "has": return String(await clipboard.has(arg as "text" | "html" | "image" | "url"));
    case "read-text": return JSON.stringify(await clipboard.readText());
    case "read-html": return JSON.stringify(await clipboard.readHtml());
    case "read-png": return sum(await clipboard.readImagePng());
    case "write-text": return JSON.stringify(await clipboard.writeText(arg));
    case "write-secret": return JSON.stringify(await clipboard.writeText(arg, { sensitive: true, localOnly: true }));
    case "write-all": return JSON.stringify(await clipboard.write({ text: "héllo ☃ all", html: "<b>all</b>", url: "https://example.org/a", imagePng: pattern(1 << 20) }));
    case "write-none": await clipboard.write({}); return "accepted";
    case "clear": await clipboard.clear(); return "cleared";
    case "expiry": await clipboard.writeText("x", { expiresInMs: 1000 }); return "accepted";
    default: return "unknown command";
  }
}

async function main(): Promise<void> {
  console.log("ready");
  let pending = "";
  const reader = process.stdin().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += text.decode(value, { stream: true });
    for (let nl = pending.indexOf("\n"); nl >= 0; nl = pending.indexOf("\n")) {
      const line = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      if (line === "quit") return;
      try {
        console.log("ok " + await run(line));
      } catch (e) {
        console.log("err " + (e instanceof PlatformError ? e.code : "other"));
      }
    }
  }
}

await main();
