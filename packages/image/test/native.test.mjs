// resizeImage in a native program without Lapis (e2e/main.ts), against the default archive.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { buildProgram } from "../../compiler/test/support/build-program.mjs";

const lith = resolve(import.meta.dirname, "../../..");

/** `rows` are the pixels the file really holds; fewer than `height` make a decompression bomb with a valid header. */
function png(width, height, rows = height) {
  const chunk = (type, body) => {
    const data = Buffer.concat([Buffer.from(type), body]), out = Buffer.alloc(data.length + 8);
    out.writeUInt32BE(body.length, 0);
    data.copy(out, 4);
    out.writeUInt32BE(crc32(data), data.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2], 8);
  const pixels = Buffer.alloc((width * 3 + 1) * rows, 0x40);
  for (let y = 0; y < rows; y++) pixels[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(pixels, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

test("a program without a user interface shrinks photos beyond 16 megapixels", () => {
  const prefix = execFileSync(process.execPath, [join(lith, "tools/lith-native.mjs"), "prefix"], { cwd: lith, encoding: "utf8" }).trim();
  const dir = mkdtempSync(join(tmpdir(), "lith-image-"));
  try {
    cpSync(join(import.meta.dirname, "e2e"), dir, { recursive: true });
    writeFileSync(join(dir, "big.png"), png(6000, 4000));
    writeFileSync(join(dir, "bomb.png"), png(60000, 60000, 1));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "image-e2e", private: true, type: "module", dependencies: { "@typelith/image": `file:${join(lith, "packages/image")}` } }));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: join(lith, "examples/tsconfig.base.json"), compilerOptions: { allowImportingTsExtensions: true, paths: {
      "@typelith/image": [join(lith, "packages/image/src/index.ts")],
    } }, files: ["main.ts"] }));
    const exe = join(dir, "app");
    buildProgram(["--release", "--project", join(dir, "tsconfig.json"), "-o", exe], { cwd: dir, env: { ...process.env, LITH_HOME: prefix } });
    const run = spawnSync(exe, [join(dir, "big.png"), join(dir, "bomb.png")], { cwd: dir, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.replace(/(ERR_IMAGE_DATA the image is damaged).*/, "$1"), `image/png 6000 4000
image/jpeg 6000 4000
image/jpeg 320 213 true
image/png 320 213 true
image/webp 320 213 true
100 200 300 400 500 600
ERR_IMAGE_DATA the image is damaged
ERR_IMAGE_TYPE not a PNG, JPEG, WebP or GIF image; convert it to JPEG or PNG
RangeError resizeImage: maxSide must be an integer from 1 to 65535, not 0
ERR_IMAGE_SIZE
`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
