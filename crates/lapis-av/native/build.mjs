// Build in a private directory. A test build never replaces a distributable library.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "../../../tools/lib/cli.mjs";
import { toolchain } from "../../../tools/lib/toolchain.mjs";
import { linuxArchive } from "../../../tools/build/liblith-cas.mjs";
import { publishCopy, publishText } from "../../../tools/build/prefix-publish.mjs";
import { linuxGnu } from "../../../packages/compiler/src/driver/toolchain/toolchain.ts";
import { formatLicenses } from "../../../packages/compiler/src/util/licenses.ts";

const version = "9.0.3", tarball = "ffmpeg-" + version + ".tar.xz";
const url = "https://ffmpeg.org/releases/" + tarball;
const digest = "ca9648b3add91f598ae8fecdddc18d8e58adc210efff22fd14a3ed39664aa7da";
const { values, positionals: [target, extra] } = parse(process.argv.slice(2), ["from", "without"], ["sanitize"]);
const arch = linuxGnu(target)?.name;
if (process.platform !== "linux" || !arch || extra !== undefined)
  throw Error("on Linux: node crates/lapis-av/native/build.mjs <x86_64-unknown-linux-gnu|aarch64-unknown-linux-gnu> [--from DIR] [--without h264,hevc,aac] [--sanitize]");
const { prefix: home, triple } = toolchain(), prefix = resolve(home);
if (values.sanitize && triple !== target) throw Error("NOT RUN: sanitizer tests require a native " + target + " host");
if (arch === "x86_64" && spawnSync("nasm", ["-v"]).status !== 0) throw Error("install nasm for x86_64 (required for FFmpeg assembly)");

const codecs = [
  "h264", "hevc", "vp8", "vp9", "mpeg4", "mpeg2video", "aac", "aac_latm", "mp3float", "ac3", "eac3",
  "dca", "truehd", "mlp", "flac", "alac", "opus", "vorbis",
  ...["s16le", "s24le", "s32le", "f32le", "u8", "s16be", "s24be", "bluray"].map(f => "pcm_" + f),
];
const omit = new Set(values.without?.split(","));
for (const name of omit) if (!codecs.includes(name)) throw Error("unknown decoder: " + name);
if (omit.has("aac")) omit.add("aac_latm");
if (omit.has("ac3")) omit.add("eac3");
const decoders = codecs.filter(c => !omit.has(c));
if (!decoders.length) throw Error("at least one decoder is required");
const demuxers = ["mov", "matroska", "mp3", "flac", "ogg", "wav", "aac", "mpegts", "avi"].filter(d => d !== "aac" || !omit.has(d));
const parsers = new Set(decoders.flatMap(c => ({
  mpeg4: "mpeg4video", mpeg2video: "mpegvideo", mp3float: "mpegaudio", truehd: "mlp", eac3: "ac3",
})[c] ?? (c === "alac" || c.startsWith("pcm_") ? [] : c)));
const filters = ["extract_extradata", ...["h264", "hevc"].filter(c => !omit.has(c)).map(c => c + "_mp4toannexb")];
if (!omit.has("aac")) filters.push("aac_adtstoasc");
if (!omit.has("vp9")) filters.push("vp9_superframe_split");

const { clang, cflags, ldflags } = linuxArchive(target, prefix);
const here = import.meta.dirname, root = resolve(here, "../../.."), out = join(root, "out");
mkdirSync(out, { recursive: true });
using temp = mkdtempDisposableSync(join(out, "av-" + arch + "-"));
const cwd = join(temp.path, "build"), source = join(temp.path, "ffmpeg-" + version);
mkdirSync(cwd);
const bytes = values.from === undefined ? execFileSync("curl", ["-fsSL", "--retry", "3", url], { maxBuffer: 64 << 20 })
  : readFileSync(join(values.from, tarball));
if (createHash("sha256").update(bytes).digest("hex") !== digest) throw Error("SHA-256 mismatch: " + tarball);
execFileSync("tar", ["-xJf", "-", "--no-same-owner", "-C", temp.path], { input: bytes });

// configure records its arguments in the library. Give even a Nix toolchain local, reproducible names.
symlinkSync(resolve(clang), join(cwd, "clang"));
// The prefix maps of cflags name no file of their own, and hide what the local names already do.
const local = cflags.filter(flag => !flag.startsWith("-ffile-prefix-map=")).map(flag => {
  if (flag.startsWith("--target=")) return flag;
  const at = flag.indexOf("="), name = flag.slice(0, at).replace(/^-+/, "");
  symlinkSync(flag.slice(at + 1), join(cwd, name));
  return flag.slice(0, at + 1) + "./" + name;
});
const maps = ["-ffile-prefix-map=" + root + "=/lith", "-ffile-prefix-map=/nix/store=/toolchain"];
const env = { ...process.env, PATH: cwd + ":" + join(prefix, "bin") + ":" + process.env.PATH,
  LC_ALL: "C", CFLAGS: maps.join(" "), CPPFLAGS: "", LDFLAGS: "", CXXFLAGS: "",
  ASFLAGS: arch === "aarch64" ? local.join(" ") : "" };
const run = (cmd, args) => execFileSync(cmd, args, { cwd, env, stdio: "inherit" });
const sanitize = values.sanitize ? ["-fsanitize=address,undefined", "-fno-omit-frame-pointer", "-fno-sanitize-recover=all"] : [];
const flags = ["-fPIC", "-ffunction-sections", "-fdata-sections", ...sanitize];
const configure = [
  "--target-os=linux", "--arch=" + arch, "--enable-cross-compile", "--cc=clang", "--ar=llvm-ar", "--ranlib=llvm-ranlib", "--nm=llvm-nm",
  "--extra-cflags=" + [...local, ...flags].join(" "), "--extra-ldflags=" + [...local, "-fuse-ld=lld", ...sanitize].join(" "),
  "--disable-everything", "--disable-autodetect", "--disable-programs", "--disable-doc", "--disable-avdevice",
  "--disable-avfilter", "--disable-swscale", "--disable-network", "--disable-gpl", "--disable-nonfree",
  "--disable-encoders", "--disable-muxers", "--disable-protocols", "--disable-shared", "--enable-static",
  "--enable-pic", "--enable-pthreads", "--enable-swresample", "--disable-debug", "--optflags=-O2",
  ...(arch === "x86_64" ? ["--enable-x86asm", "--x86asmexe=nasm", "--disable-avx512", "--disable-avx512icl"] : []),
  "--enable-decoder=" + decoders.join(","), "--enable-demuxer=" + demuxers.join(","),
  "--enable-parser=" + [...parsers].join(","), "--enable-bsf=" + filters.join(","),
];
run("../ffmpeg-" + version + "/configure", configure);
const config = readFileSync(join(cwd, "config.h"), "utf8");
if (!/^#define FFMPEG_LICENSE "LGPL version 2\.1 or later"$/m.test(config)) throw Error("expected LGPL version 2.1 or later");
const asm = arch === "x86_64" ? "X86ASM" : "NEON";
if (!config.includes("#define HAVE_" + asm + " 1\n")) throw Error("FFmpeg did not enable " + asm + " assembly");
const components = readFileSync(join(cwd, "config_components.h"), "utf8");
for (const [type, wanted] of Object.entries({ ENCODER: [], MUXER: [], PROTOCOL: [], DECODER: decoders, DEMUXER: demuxers })) {
  const rows = [...components.matchAll(new RegExp("^#define CONFIG_(\\w+)_" + type + " ([01])$", "gm"))];
  const enabled = rows.filter(m => m[2] === "1").map(m => m[1].toLowerCase()).sort();
  // configure can select decoder dependencies (e.g. H.263 for MPEG-4). Only the requested names reach lav_open.
  const unexpected = type === "DECODER" ? enabled.some(d => omit.has(d)) : enabled.length !== wanted.length;
  if (!rows.length || unexpected || wanted.some(d => !enabled.includes(d)))
    throw Error("unexpected " + type + " list: " + enabled.join());
}
const libs = ["avformat", "avcodec", "swresample", "avutil"].map(lib => "lib" + lib + "/lib" + lib + ".a");
run("make", ["-j" + Math.min(availableParallelism(), 8), ...libs]);
const name = "liblapis_av.so", file = join(cwd, name);
writeFileSync(join(cwd, "exports.map"), "{ global: lav_*; local: *; };\n");
run(resolve(clang), [...new Set([...cflags, ...ldflags]), ...flags, ...maps, "-std=c11", "-O2", "-I.", "-I" + source,
  "-DLAV_DECODERS=" + JSON.stringify(decoders.join(",")), join(here, "lapis_av.c"),
  "-shared", "-Wl,--gc-sections,--version-script=exports.map,-Bsymbolic,-soname," + name,
  ...(values.sanitize ? [] : ["-Wl,-z,defs,-s"]), "-Wl,--start-group", ...libs, "-Wl,--end-group", "-lm", "-pthread", "-ldl", "-o", file]);

if (values.sanitize) {
  const { testLibrary } = await import("./test/run.mjs");
  testLibrary(cwd, target, { clang, cflags, ldflags, sanitize, omit });
} else {
  const elf = execFileSync("readelf", ["-Wd", "--dyn-syms", file], { env, encoding: "utf8" });
  if (/\((RPATH|RUNPATH)\)/.test(elf)) throw Error("unexpected loader path");
  if (!elf.includes("@GLIBC_") || /\(NEEDED\).*\[lib(?:av|sw)/.test(elf)) throw Error("unexpected shared library dependencies");
  const exports = execFileSync("llvm-nm", ["-D", "-g", "--defined-only", "-j", file], { env, encoding: "utf8" });
  if (exports.trim().split(/\s+/).sort().join() !== "lav_abi,lav_close,lav_error,lav_next,lav_open,lav_seek")
    throw Error("unexpected exported symbols: " + exports);
  for (const [symbol, major, minor, patch] of elf.matchAll(/@GLIBC_(\d+)\.(\d+)(?:\.(\d+))?/g))
    if (+major > 2 || (+major === 2 && (+minor > 31 || (+minor === 31 && +patch > 0)))) throw Error(symbol);
  const binary = readFileSync(file);
  for (const path of [root, prefix, "/nix/store", ...cflags.map(f => f.split("=")[1]).filter(p => p.startsWith("/"))])
    if (binary.includes(path)) throw Error("build path in " + file + ": " + path);
  if (binary.length > 8_000_000) throw Error(name + " exceeds 8 MB: " + binary.length + " bytes");
  const notice = [
    "FFmpeg " + version + ", Copyright the FFmpeg developers. LGPL version 2.1 or later.",
    "Source: " + url, "SHA-256: " + digest,
    "You may replace liblapis_av.so with your own library implementing the same lapis_av.h interface.",
    "The build directory has symlinks clang, sysroot and resource-dir for the target toolchain.",
    "../ffmpeg-" + version + "/configure " + configure.map(arg => arg.includes(" ") ? "'" + arg + "'" : arg).join(" "),
    "", readFileSync(join(source, "COPYING.LGPLv2.1"), "utf8"),
  ].join("\n");
  const dest = join(prefix, "lib/lith", target, name);
  publishText(dest + ".licenses.txt", formatLicenses([{ name: "FFmpeg", version, texts: [notice] }]));
  publishCopy(file, dest);
  console.log(dest, binary.length, "bytes");
}
