// The e2e program of test/android.test.mjs for @lapisui/clipboard: a fixed script of operations, each reported through android.util.Log
// (tag LithE2E) as "step <n> <json>" and followed by a pause so the test can query the platform before the next step.
import { clear, has, readHtml, readText, readImagePng, write, writeText } from "@lapisui/clipboard";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
async function kinds(): Promise<string> {
  return JSON.stringify({ text: await has("text"), html: await has("html"), image: await has("image"), url: await has("url") });
}
async function code(f: () => Promise<unknown>): Promise<string> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

// Valid 1x1 red PNG (68 bytes).
const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
  0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54,
  0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00,
  0x18, 0xdd, 0x8d, 0xb0,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
]);

function sameBytes(a: Uint8Array | null, b: Uint8Array): boolean {
  if (a === null || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < b.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function main(): Promise<void> {
  // The first thing the program does with the clipboard is a write.
  logLine("step 0 " + JSON.stringify(await writeText("first")));
  await clear();
  logLine("step 1 " + JSON.stringify({ has: await kinds(), text: await readText(), html: await readHtml() }));
  await pause(3000);
  const receipt = await writeText("héllo lith ✓");
  logLine("step 2 " + JSON.stringify({ receipt, has: await kinds(), text: await readText(), html: await readHtml() }));
  await pause(3000);
  await write({ text: "plain part", html: "<b>bold</b> part" });
  logLine("step 3 " + JSON.stringify({ has: await kinds(), text: await readText(), html: await readHtml() }));
  await pause(3000);
  await write({ url: "https://example.com/a?b=c" });
  logLine("step 4 " + JSON.stringify({ has: await kinds() }));
  await pause(3000);
  const sensitive = await writeText("s3cr3t", { sensitive: true });
  logLine("step 5 " + JSON.stringify({ sensitive, text: await readText() }));
  await pause(3000);
  logLine("step 6 " + JSON.stringify({
    localOnly: await code(() => writeText("x", { localOnly: true })), expires: await code(() => writeText("x", { expiresInMs: 100 })),
    emptyImage: await code(() => write({ imagePng: new Uint8Array(0) })), empty: await code(() => write({})), noImage: await readImagePng(),
    stillSensitive: await readText(),
  }));
  await pause(3000);
  const imgReceipt = await write({ imagePng: PNG_1X1 });
  const gotImg = await readImagePng();
  logLine("step 7 " + JSON.stringify({ receipt: imgReceipt, has: await kinds(), len: gotImg?.byteLength ?? -1, exact: sameBytes(gotImg, PNG_1X1) }));
  await pause(3000);
  await clear();
  logLine("step 8 " + JSON.stringify({ has: await kinds(), text: await readText(), img: await readImagePng() }));
  await pause(3000);
  await write({ html: "<p>a &amp; b&#x21;</p>" });
  logLine("step 9 " + JSON.stringify(await readText()));
  await pause(2000);
  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
