// @lapisui/clipboard on Windows: test/windows/clipboard-main.ts built with
// `lith build` (dev and release) on Windows runs in the console session against
// the real clipboard; PowerShell (Get-Clipboard / Set-Clipboard / System.Windows.Forms) checks every step.
// Not on Windows or no console user: NOT-RUN with the reason, never a pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { cfHtml, cfHtmlFragment } from "../src/host/windows-html.ts";
import { consoleSession } from "../../bindgen-windows/test-support/session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const session = consoleSession();

test("CF_HTML offsets count UTF-8 bytes and the fragment reads back", () => {
  const block = cfHtml("<b>ä✓</b>");
  const text = new TextDecoder().decode(block);
  const at = (k) => Number(new RegExp(k + ":(\\d+)").exec(text)[1]);
  assert.equal(new TextDecoder().decode(block.subarray(at("StartFragment"), at("EndFragment"))), "<b>ä✓</b>");
  assert.equal(at("EndHTML"), block.length);
  assert.equal(cfHtmlFragment(block), "<b>ä✓</b>");
});

const PS = String.raw`
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$t = 'hello ' + [char]0x2713 + ' clip'
$tf = Join-Path $dir 'text.txt'
[IO.File]::WriteAllText($tf, $t, (New-Object Text.UTF8Encoding $false))
& $exe write "@$tf"
"truth-get " + ((Get-Clipboard -Raw) -eq $t)
Set-Clipboard -Value ('from ps ' + [char]0xE4)
& $exe read
& $exe write-sensitive secret
$o = [Windows.Forms.Clipboard]::GetDataObject()
foreach ($f in 'ExcludeClipboardContentFromMonitorProcessing', 'CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard') {
  $d = $o.GetData($f); $b = if ($d -is [IO.MemoryStream]) { ($d.ToArray() | % { $_ }) -join ',' } else { "$d" }
  "truth-format $f " + $o.GetDataPresent($f) + " $b"
}
"truth-text " + [Windows.Forms.Clipboard]::GetText()
& $exe write-html bold
"truth-html " + ([Windows.Forms.Clipboard]::GetText('Html') -match '<!--StartFragment--><b>bold</b><!--EndFragment-->') + " " + [Windows.Forms.Clipboard]::GetText()
& $exe read-html
$bmp = New-Object Drawing.Bitmap 3, 2
$bmp.SetPixel(0, 0, [Drawing.Color]::FromArgb(255, 255, 0, 0)); $bmp.SetPixel(1, 0, [Drawing.Color]::FromArgb(255, 0, 255, 0))
$bmp.SetPixel(2, 0, [Drawing.Color]::FromArgb(255, 0, 0, 255)); $bmp.SetPixel(0, 1, [Drawing.Color]::FromArgb(255, 10, 20, 30))
$bmp.SetPixel(1, 1, [Drawing.Color]::FromArgb(255, 255, 255, 255)); $bmp.SetPixel(2, 1, [Drawing.Color]::FromArgb(255, 0, 0, 0))
[Windows.Forms.Clipboard]::SetImage($bmp)
"truth-png-format " + [Windows.Forms.Clipboard]::ContainsData('PNG')
$png = Join-Path $dir 'clip.png'
& $exe read-image $png
$img = [Drawing.Bitmap]::FromFile($png)
"truth-pixels " + $img.Width + "x" + $img.Height + " " + ((0..1 | % { $y = $_; 0..2 | % { $c = $img.GetPixel($_, $y); "{0:x2}{1:x2}{2:x2}" -f $c.R, $c.G, $c.B } }) -join ',')
$img.Dispose()
& $exe expires
& $exe clear
"truth-cleared " + ($null -eq (Get-Clipboard)) + " " + [Windows.Forms.Clipboard]::GetDataObject().GetFormats().Count
`;

for (const mode of ["dev", "release"]) {
  test(`a lith program uses the real Windows clipboard through @lapisui/clipboard (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/clipboard-main.ts"), "clipboard", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    const image = r.stdout.match(/^image (true|false) (\S+)/m);
    assert.ok(image && image[1] === "true" && image[2].startsWith("89504e470d0a1a0a:"), r.stdout);
    assert.deepEqual(lines.filter(l => !l.startsWith("image ")), [
      `receipt {"sensitive":false,"localOnly":false,"expiresInMs":null}`,
      "truth-get True",
      `text "from ps ä" has true`,
      `receipt {"sensitive":true,"localOnly":true,"expiresInMs":null}`,
      "truth-format ExcludeClipboardContentFromMonitorProcessing True 0,0,0,0",
      "truth-format CanIncludeInClipboardHistory True 0,0,0,0",
      "truth-format CanUploadToCloudClipboard True 0,0,0,0",
      "truth-text secret",
      "html written",
      "truth-html True bold",
      `html "<b>bold</b>"`,
      "truth-png-format False", // a Forms bitmap is CF_DIB / CF_DIBV5 only: readImagePng converts
      "truth-pixels 3x2 ff0000,00ff00,0000ff,0a141e,ffffff,000000",
      "error UNSUPPORTED_OPTION",
      "cleared false",
      "truth-cleared True 0",
    ]);
  });
}

test("a failed GlobalLock frees the allocation, touches no memory and closes the clipboard", async () => {
  const log = [];
  const { write, writeText } = await importWithStubs(new URL("../src/host/windows.ts", import.meta.url), {
    "@typelith/bindgen-windows/win32": `export const fromWide = String, lastError = () => 6, wide = (s) => Uint8Array.from(s, c => c.charCodeAt(0)), writeU32 = () => {};`,
    "lith:ffi": `export const toBuffer = (pointer) => { state.push("toBuffer " + pointer); return new Uint8Array(64); };`,
    "./windows-png.js": "export const dibToPng = () => null;",
    "../gen/windows.gen.js": `
      export const CF_DIB = 8, CF_DIBV5 = 17, CF_UNICODETEXT = 13, GMEM_MOVEABLE = 2;
      const call = (name, result) => (...args) => { state.push([name, ...args.filter(a => a === 77n)].join(" ")); return result; };
      export const CreateWindowExW = () => 5n, DestroyWindow = call("DestroyWindow", 1), OpenClipboard = call("OpenClipboard", 1), CloseClipboard = call("CloseClipboard", 1),
        EmptyClipboard = () => 1, RegisterClipboardFormatW = () => 1, Sleep = () => {}, IsClipboardFormatAvailable = () => 0, GetClipboardData = () => 0n, GlobalSize = () => 0n,
        GlobalAlloc = call("GlobalAlloc", 77n), GlobalLock = call("GlobalLock", 0n), GlobalUnlock = call("GlobalUnlock", 1), GlobalFree = call("GlobalFree", 0n),
        SetClipboardData = call("SetClipboardData", 1n);`,
  }, log);
  await assert.rejects(write({}), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(log, [], "nothing to write leaves the clipboard alone");
  await assert.rejects(writeText("x"), { code: "INTERNAL" });
  assert.deepEqual(log, ["OpenClipboard", "GlobalAlloc", "GlobalLock 77", "GlobalFree 77", "CloseClipboard", "DestroyWindow"]);
});

test("dibToPng rejects headerSize < 40, INT32_MIN height, and truncated BI_BITFIELDS", async () => {
  const { registerHooks } = await import("node:module");
  const compStub = "data:text/javascript," + encodeURIComponent(`
    import { crc32 as zCrc32, deflateSync } from "node:zlib";
    export { deflateSync };
    export function crc32(b) { return zCrc32(b) >>> 0; }
  `);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "lith:compress") return { url: compStub, shortCircuit: true };
      return next(specifier, context);
    },
  });
  try {
    const { dibToPng } = await import(new URL("../src/host/windows-png.ts?test=wp20-5", import.meta.url).href);
    const makeDib = (headerSize, width, height, bits, comp, totalLen) => {
      const b = new Uint8Array(totalLen);
      const v = new DataView(b.buffer);
      v.setUint32(0, headerSize, true);
      v.setInt32(4, width, true);
      v.setInt32(8, height, true);
      v.setUint16(14, bits, true);
      v.setUint32(16, comp, true);
      return b;
    };
    // Valid 1x1 32-bit BI_RGB DIB succeeds.
    const valid = makeDib(40, 1, 1, 32, 0, 44);
    const png = dibToPng(valid);
    assert.ok(png !== null && png[0] === 0x89 && png[1] === 0x50, "valid 1x1 DIB converts to PNG");

    // headerSize < 40 must return null (previously parsed header bytes as pixels!).
    assert.equal(dibToPng(makeDib(12, 1, 1, 32, 0, 44)), null, "headerSize=12 must return null");
    assert.equal(dibToPng(makeDib(0, 1, 1, 32, 0, 44)), null, "headerSize=0 must return null");

    // rawHeight = INT32_MIN (-2147483648) must return null.
    assert.equal(dibToPng(makeDib(40, 1, -2147483648, 32, 0, 44)), null, "INT32_MIN height must return null");

    // BI_BITFIELDS with headerSize=40 and only 44 bytes (no room for 12-byte masks + pixel) must return null.
    assert.equal(dibToPng(makeDib(40, 1, 1, 32, 3, 44)), null, "truncated BI_BITFIELDS must return null");
  } finally {
    hook.deregister();
  }
});

test("the marks of a secret are set before the secret, and a bitmap is encoded with the clipboard closed", async () => {
  const log = [];
  const { readImagePng, write } = await importWithStubs(new URL("../src/host/windows.ts?order", import.meta.url), {
    "@typelith/bindgen-windows/win32": `export const fromWide = String, lastError = () => 8, wide = () => new Uint8Array(2), writeU32 = () => {};`,
    "lith:ffi": `export const toBuffer = () => new Uint8Array(64);`,
    "./windows-png.js": `export const dibToPng = () => { state.push("encode"); return new Uint8Array(1); };`,
    "../gen/windows.gen.js": `
      export const CF_DIB = 8, CF_DIBV5 = 17, CF_UNICODETEXT = 13, GMEM_MOVEABLE = 2;
      const names = [];
      export const CreateWindowExW = () => 5n, DestroyWindow = () => 1, OpenClipboard = () => 1, CloseClipboard = () => { state.push("close"); return 1; },
        EmptyClipboard = () => 1, RegisterClipboardFormatW = () => names.push(0) + 100, Sleep = () => {}, IsClipboardFormatAvailable = () => 0,
        GetClipboardData = id => id === CF_DIB ? 9n : 0n, GlobalSize = () => 4n, GlobalAlloc = () => 7n, GlobalLock = () => 7n, GlobalUnlock = () => 1, GlobalFree = () => 0n,
        SetClipboardData = id => { state.push(id === CF_UNICODETEXT ? "text" : "other"); return 1n; };`,
  }, log);
  await write({ text: "secret" }, { sensitive: true });
  assert.equal(log.indexOf("text"), 3, log.join());
  log.length = 0;
  await readImagePng();
  assert.deepEqual(log, ["close", "encode"]);
});
