// node crates/lapis-av/native/test/run.mjs tests the installed native library. build.mjs --sanitize calls the same test.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mp4 } from "../../../../packages/video/test/android/clip.mjs";
import { toolchain } from "../../../../tools/lib/toolchain.mjs";
import { linuxArchive } from "../../../../tools/build/liblith-cas.mjs";
import { linuxGnu } from "../../../../packages/compiler/src/driver/toolchain/toolchain.ts";

const cat = (...items) => Buffer.concat(items.map(x => Buffer.from(x)));
const le = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const chunk = (name, ...data) => {
  const body = cat(...data);
  return cat(name, le(body.length), body);
};

function wav() {
  // 1 second, stereo, 8 kHz. The channels average to a constant 0.25.
  const data = Buffer.alloc(32000);
  for (let i = 0; i < 8000; ++i) {
    data.writeInt16LE(i, i * 4);
    data.writeInt16LE(16384 - i, i * 4 + 2);
  }
  return chunk("RIFF", "WAVE", chunk("fmt ", [1, 0, 2, 0], le(8000), le(32000), [4, 0, 16, 0]), chunk("data", data));
}

function flac() {
  // STREAMINFO without MD5. Four fixed blocks of 256 verbatim signed 16-bit samples, mono at 8000 Hz.
  const info = Buffer.alloc(34);
  info.writeUInt16BE(256);
  info.writeUInt16BE(256, 2);
  info.writeBigUInt64BE((8000n << 44n) | (15n << 36n) | 1024n, 10);
  function crc(data, bits, poly) {
    let v = 0;
    for (const byte of data) {
      v ^= byte << (bits - 8);
      for (let i = 0; i < 8; i++) v = ((v << 1) ^ ((v & (1 << (bits - 1))) ? poly : 0)) & ((1 << bits) - 1);
    }
    return v;
  }
  const blocks = Array.from({ length: 4 }, (_, k) => {
    const header = [0xff, 0xf8, 0x80, 8, k];
    const samples = Buffer.alloc(512);
    for (let i = 0; i < 256; ++i) samples.writeInt16BE(k * 256 + i - 512, i * 2);
    const frame = cat(header, [crc(header, 8, 7), 2], samples);
    const check = crc(frame, 16, 0x8005);
    return cat(frame, [check >> 8, check & 255]);
  });
  return cat("fLaC", [0x80, 0, 0, 34], info, ...blocks);
}

function avc() {
  // Give the track a clockwise quarter turn.
  const clip = mp4();
  const matrix = clip.indexOf("tkhd") + 44;
  [0, 65536, 0, -65536, 0, 0, 0, 0, 1 << 30].forEach((v, i) => clip.writeInt32BE(v, matrix + i * 4));
  return clip;
}

function resized(clip) {
  // The last picture gets a 2 by 2 macroblock SPS, its original PPS, its first macroblock and three predicted from it.
  const spsBits = "11" + "011" + "010" + "0" + "010".repeat(2) + "11001";
  const sps = cat([0x67, 66, 0xc0, 10], spsBits.padEnd(24, "0").match(/.{8}/g).map(s => parseInt(s, 2)));
  const ppsAt = clip.indexOf("avcC") + 4 + 8 + clip.readUInt16BE(clip.indexOf("avcC") + 10) + 1;
  const pps = clip.subarray(ppsAt + 2, ppsAt + 2 + clip.readUInt16BE(ppsAt));
  const sizes = clip.indexOf("stsz") + 16, last = clip.length - clip.readUInt32BE(sizes + 12);
  const nal = b => { const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return cat(n, b); };
  // NAL byte, 3 header bytes and the pixels of block zero. Then blocks as in clip.mjs: only the last touches no PCM block.
  const rest = "0010011000011001001100001100100111" + "1";
  const sample = cat(nal(sps), nal(pps), nal(cat(clip.subarray(last + 4, last + 4 + 1 + 3 + 384),
    rest.padEnd(40, "0").match(/.{8}/g).map(s => parseInt(s, 2)))));
  const result = cat(clip.subarray(0, last), sample);
  result.writeUInt32BE(sample.length, sizes + 12);
  const mdat = result.indexOf("mdat") - 4;
  result.writeUInt32BE(result.length - mdat, mdat);
  return result;
}

function huge() {
  // AVI with a BITMAPINFOHEADER declaring a 60000 x 60000 H.264 picture.
  const dim = cat(le(60000), le(60000));
  const main = chunk("avih", le(40000), Buffer.alloc(12), le(1), le(0), le(1), le(0), dim, Buffer.alloc(16));
  const stream = chunk("strh", "vidsH264", Buffer.alloc(12), le(1), le(25), le(0), le(1), Buffer.alloc(20));
  const format = chunk("strf", le(40), dim, [1, 0, 24, 0], "H264", Buffer.alloc(20));
  return chunk("RIFF", "AVI ", chunk("LIST", "hdrl", main, chunk("LIST", "strl", stream, format)),
    chunk("LIST", "movi", chunk("00dc", [0, 0, 1, 9, 16, 0])));
}

export function testLibrary(dir, target, { clang, cflags, ldflags, sanitize = [], omit = new Set() }) {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lav-"));
  const exe = join(tmp.path, "decode"), video = avc();
  const broken = Buffer.from(video);
  // Impossible NAL lengths in the second and final sync samples. The third must still be readable.
  const first = video.indexOf("mdat") + 4, size = video.readUInt32BE(video.indexOf("stsz") + 16);
  for (const i of [1, 3]) broken.writeUInt32BE(0x7fffffff, first + i * size);
  // Change the sample entry, leaving the compatible brand in ftyp alone.
  const av1 = Buffer.from(video);
  av1.write("av01", av1.indexOf("avc1", av1.indexOf("stsd")));
  const fixtures = { wave: wav(), lossless: flac(), video, broken, resized: resized(video), huge: huge(), av1, pq: mp4(true) };
  const header = Object.entries(fixtures).map(([name, bytes]) => {
    assert.ok(bytes.length < 40000);
    const rows = [];
    for (let i = 0; i < bytes.length; i += 128) rows.push(bytes.subarray(i, i + 128).join(","));
    return "static const uint8_t " + name + "[] = {\n" + rows.join(",\n") + "};\n";
  });
  writeFileSync(join(tmp.path, "fixtures.h"), header.join(""));
  const env = { ...process.env, LD_LIBRARY_PATH: dir, ASAN_OPTIONS: "detect_leaks=1:halt_on_error=1", UBSAN_OPTIONS: "halt_on_error=1" };
  execFileSync(clang, [...new Set([...cflags, ...ldflags]), ...sanitize, "-std=c11", "-Wall", "-Wextra", "-Werror", "-I" + tmp.path,
    join(import.meta.dirname, "decode.c"), "-L" + dir, "-llapis_av", "-lm",
    "-Wl,--dynamic-linker=" + linuxGnu(target).interpreter, "-o", exe], { stdio: "inherit" });
  execFileSync(exe, [...omit], { env, stdio: "inherit", timeout: 180000 });
}

if (import.meta.main) {
  if (process.platform !== "linux") throw Error("NOT RUN: requires native Linux");
  const { prefix, triple, libDir } = toolchain();
  testLibrary(libDir, triple, linuxArchive(triple, prefix));
}
