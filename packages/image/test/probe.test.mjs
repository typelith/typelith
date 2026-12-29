// probeImage reads type and shown size from the header alone, for whatever the header says.
import assert from "node:assert/strict";
import test from "node:test";
import { ImageError } from "../src/error.ts";
import { probeBytes } from "../src/probe.ts";

const ascii = (s) => Buffer.from(s, "latin1");
const u16be = (n) => [n >> 8, n & 255], u32be = (n) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const u32le = (n) => u32be(n).reverse(), u24le = (n) => u32le(n).slice(0, 3);
const bytes = (...parts) => new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p))));

function tiff(orientation, little) {
  return little
    ? bytes(ascii("II*\0"), u32le(8), [2, 0], [0x0f, 1, 2, 0], u32le(1), u32le(0), [0x12, 1, 3, 0], u32le(1), [orientation, 0, 0, 0], u32le(0))
    : bytes(ascii("MM\0*"), u32be(8), [0, 1], [1, 0x12, 0, 3], u32be(1), [0, orientation, 0, 0], u32be(0));
}
const segment = (marker, body) => bytes([0xff, marker], u16be(body.length + 2), body);
const jpeg = (width, height, ...before) => bytes([0xff, 0xd8], ...before, segment(0xc2, bytes([8], u16be(height), u16be(width), [3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])));
const chunk = (type, body) => bytes(u32be(body.length), ascii(type), body, [0, 0, 0, 0]);
const png = (width, height, ...between) => bytes([0x89], ascii("PNG\r\n\x1a\n"), chunk("IHDR", bytes(u32be(width), u32be(height), [8, 6, 0, 0, 0])), ...between, chunk("IDAT", bytes([0])));
const riff = (...chunks) => bytes(ascii("RIFF"), u32le(4), ascii("WEBP"), ...chunks);
const part = (type, body) => bytes(ascii(type), u32le(body.length), body, body.length % 2 ? [0] : []);
const extended = (flags, width, height) => part("VP8X", bytes([flags, 0, 0, 0], u24le(width - 1), u24le(height - 1)));

const size = (b) => { const i = probeBytes(b); return [i.mime, i.width, i.height]; };

test("the size of every type", () => {
  assert.deepEqual(size(png(70000, 3)), ["image/png", 70000, 3]);
  assert.deepEqual(size(jpeg(8000, 6000)), ["image/jpeg", 8000, 6000]);
  assert.deepEqual(size(bytes(ascii("GIF89a"), [1, 2, 3, 0], [0, 0, 0])), ["image/gif", 513, 3]);
  assert.deepEqual(size(riff(part("VP8 ", bytes([0, 0, 0, 0x9d, 1, 0x2a], [0x20, 0x43], [0x58, 0x02])))), ["image/webp", 0x320, 0x258]);
  assert.deepEqual(size(riff(part("VP8L", bytes([0x2f], u32le((799) | (599 << 14)), [0, 0, 0, 0, 0])))), ["image/webp", 800, 600]);
  assert.deepEqual(size(riff(extended(0, 16000, 9))), ["image/webp", 16000, 9]);
});

test("a picture marked as lying on its side counts as upright", () => {
  for (const little of [true, false]) {
    for (let o = 1; o <= 8; o++) {
      const want = o >= 5 ? [600, 800] : [800, 600], exif = tiff(o, little);
      // an embedded preview has a frame of its own, inside the segment
      const preview = segment(0xe1, bytes(ascii("Exif\0\0"), exif, jpeg(160, 120)));
      assert.deepEqual(size(jpeg(800, 600, segment(0xe0, ascii("JFIF\0")), preview)).slice(1), want, `jpeg ${o}`);
      assert.deepEqual(size(png(800, 600, chunk("eXIf", exif))).slice(1), want, `png ${o}`);
      assert.deepEqual(size(riff(extended(8, 800, 600), part("ICCP", bytes([1])), part("EXIF", exif))).slice(1), want, `webp ${o}`);
    }
  }
});

test("other types and damaged headers are refused with what to do", () => {
  const code = (b) => { try { probeBytes(b); return "accepted"; } catch (e) { assert.ok(e instanceof ImageError); return e.code; } };
  assert.throws(() => probeBytes(bytes([0, 0, 0, 24], ascii("ftypheic"))), { code: "ERR_IMAGE_TYPE", message: "HEIC and AVIF images are not supported; convert it to JPEG or PNG" });
  assert.equal(code(bytes()), "ERR_IMAGE_TYPE");
  assert.equal(code(ascii("<svg/>")), "ERR_IMAGE_TYPE");
  for (const whole of [png(8, 8), jpeg(8, 8, segment(0xe1, bytes(ascii("Exif\0\0"), tiff(6, true)))), riff(extended(8, 8, 8), part("EXIF", tiff(6, true)))]) {
    for (let n = 12; n < whole.length; n++) assert.match(code(whole.subarray(0, n)), /accepted|ERR_IMAGE_DATA/);
  }
  assert.equal(code(png(0, 8)), "ERR_IMAGE_DATA");
  assert.equal(code(jpeg(8, 0)), "ERR_IMAGE_DATA");
  assert.equal(code(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0])), "ERR_IMAGE_DATA");
  // lengths that point past the end, or back to where they are, neither loop nor read outside
  const exif = tiff(6, true);
  exif.set([0xff, 0xff, 0xff, 0xff], 4);
  assert.deepEqual(size(png(800, 600, chunk("eXIf", exif))).slice(1), [800, 600]);
  const huge = png(800, 600);
  huge.set([0xff, 0xff, 0xff, 0xff], 8 + 25);
  assert.deepEqual(size(huge).slice(1), [800, 600]);
});
