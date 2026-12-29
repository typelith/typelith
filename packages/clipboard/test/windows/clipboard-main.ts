// Built for Windows by ../windows.test.mjs and run in the VM's console session; PowerShell (Get-Clipboard /
// Set-Clipboard / System.Windows.Forms.Clipboard) checks each step against the real clipboard.
import { clear, has, readHtml, readImagePng, readText, write, writeText, PlatformError } from "@lapisui/clipboard";
import { argv } from "lith:process";
import { readFileSync, writeFileSync } from "lith:fs";

const [step, arg] = argv.slice(2);
// "@<file>": the value is the file's UTF-8 text (keeps the non-ASCII checks independent of console code pages and
// command-line quoting).
const value = arg?.startsWith("@") ? new TextDecoder().decode(readFileSync(arg.slice(1))) : arg;
function hex(bytes: Uint8Array | null): string {
  if (bytes === null) return "null";
  let s = "";
  for (let i = 0; i < Math.min(bytes.length, 8); i++) s += bytes[i]!.toString(16).padStart(2, "0");
  return s + ":" + String(bytes.length);
}
try {
  if (step === "write") {
    console.log("receipt " + JSON.stringify(await writeText(value!)));
  } else if (step === "write-sensitive") {
    console.log("receipt " + JSON.stringify(await writeText(value!, { sensitive: true })));
  } else if (step === "write-html") {
    await write({ text: value!, html: "<b>" + value! + "</b>" });
    console.log("html written");
  } else if (step === "read") {
    console.log("text " + JSON.stringify(await readText()) + " has " + String(await has("text")));
  } else if (step === "read-html") {
    console.log("html " + JSON.stringify(await readHtml()));
  } else if (step === "read-image") {
    const png = await readImagePng();
    if (png !== null && value !== undefined) writeFileSync(value, png);
    console.log("image " + String(await has("image")) + " " + hex(png));
  } else if (step === "expires") {
    await writeText("x", { expiresInMs: 1000 });
    console.log("expires accepted");
  } else if (step === "clear") {
    await clear();
    console.log("cleared " + String(await has("text")));
  }
} catch (e) {
  console.log("error " + (e instanceof PlatformError ? e.code : String(e)));
}
