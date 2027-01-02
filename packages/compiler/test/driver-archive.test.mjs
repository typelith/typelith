// Reading the liblith.a manifest (src/driver/toolchain/archive.ts + prefix.ts): walks ar member headers and reads only the manifest section of object members
// (Mach-O `__LITH,__manifest`, ELF `.lith_manifest`). Manifest-like bytes elsewhere in the archive (the compiler's own read-only string pool after self-hosting) do not count.
// Archives and objects are assembled by hand (support/archive-builder.mjs: minimal ELF64 / Mach-O 64), with no toolchain; the real liblith.a is covered by e2e / corpus.

import { LAYOUT_HASH } from "../src/driver/toolchain/layout-hash.gen.ts";
import { checkoutAbi } from "./support/rt-table.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { archiveManifest, archiveMembers, decodeSymbolIndex, encodeSymbolIndex, objectSection, scanArchiveManifest } from "../src/driver/toolchain/archive.ts";
import { readLiblithManifest } from "../src/driver/project/prefix.ts";
import { ar, elf, enc, macho } from "./support/archive-builder.mjs";

const runtimeRow = (triple) => JSON.stringify({
  k: "runtime", triple, layout: { layoutHash: LAYOUT_HASH[64], layoutSymbol: "lith_layout_v" + LAYOUT_HASH[64] }, abi: checkoutAbi,
});

describe("archive.ts: ar member headers and the manifest section", () => {

  it("reads ELF64 extended section count and string index from section zero", () => {
    const data = enc("manifest");
    const obj = Buffer.from(elf([{ name: ".lith_manifest", data }]));
    const sh = Number(obj.readBigUInt64LE(40));
    obj.writeBigUInt64LE(3n, sh + 32);
    obj.writeUInt32LE(1, sh + 40);
    obj.writeUInt16LE(0, 60);
    obj.writeUInt16LE(0xffff, 62);
    assert.deepEqual(objectSection(obj, "", ".lith_manifest")?.toString(), "manifest");
    obj.writeBigUInt64LE(4n, sh + 32);
    assert.throws(() => objectSection(obj, "", ".lith_manifest"), /section table/);
  });

  it("reads the excluded section of a real Thumb ELF32 and rejects bad section tables and big-endian objects", () => {
    // LLVM 23: clang --target=thumbv8m.main-none-eabihf -c m.s -o m.o && llvm-ar rcs m.a m.o
    // .pushsection .lith_manifest,"e",%progbits
    // .ascii "{\"k\":\"inline\",\"sym\":\"thumb\"}\n"
    // .popsection
    const archive = Buffer.from("ITxhcmNoPgovICAgICAgICAgICAgICAgMCAgICAgICAgICAgMCAgICAgMCAgICAgMCAgICAgICA4ICAgICAgICAgYAoAAAAAAAAAAG0uby8gICAgICAgICAgICAwICAgICAgICAgICAwICAgICAwICAgICA2NDQgICAgIDQyNCAgICAgICBgCn9FTEYBAQEAAAAAAAAAAAABACgAAQAAAAAAAAAAAAAAuAAAAAAAAAU0AAAAAAAoAAYAAQB7ImsiOiJpbmxpbmUiLCJzeW0iOiJ0aHVtYiJ9CkEdAAAAYWVhYmkAARMAAAAGEQdNCAAJAwoIIgEkAQAAAAAAAAAAAAAAAAAAAAAAAC50ZXh0AC5saXRoX21hbmlmZXN0AC5BUk0uYXR0cmlidXRlcwAuc3RydGFiAC5zeW10YWIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJgAAAAMAAAAAAAAAAAAAAIAAAAA2AAAAAAAAAAAAAAABAAAAAAAAAAEAAAABAAAABgAAAAAAAAA0AAAAAAAAAAAAAAAAAAAABAAAAAAAAAAHAAAAAQAAAAAAAIAAAAAANAAAAB0AAAAAAAAAAAAAAAEAAAAAAAAAFgAAAAMAAHAAAAAAAAAAAFEAAAAeAAAAAAAAAAAAAAABAAAAAAAAAC4AAAACAAAAAAAAAAAAAABwAAAAEAAAAAEAAAABAAAABAAAABAAAAA=", "base64");
    const inline = [];
    assert.deepEqual(archiveManifest(archive, "m.a", inline), [{ k: "inline", sym: "thumb" }]);
    assert.deepEqual(inline.map(m => [m.name, m.symbols]), [["m.o", ["thumb"]]]);
    const obj = inline[0].data;
    assert.equal(scanArchiveManifest(archive, "m.a").pointerWidth, 32);
    const duplicate = elf([{ name: ".lith_manifest", data: objectSection(obj, "", ".lith_manifest") }]);
    const mixed = ar([{ name: "thumb.o", data: obj }, { name: "host.o", data: duplicate }]);
    assert.throws(() => archiveManifest(mixed, "mixed.a"), /host.o.*mixed manifest pointer widths/);
    const section = d => objectSection(d, "", ".lith_manifest");
    assert.equal(section(obj).toString(), '{"k":"inline","sym":"thumb"}\n');
    assert.throws(() => section(obj.subarray(0, -1)), /section table/);
    const bad = Buffer.from(obj);
    bad[5] = 2;
    assert.throws(() => section(bad), /little-endian/);
    bad[5] = 1;
    bad.writeUInt16LE(6, 0x32);
    assert.throws(() => section(bad), /section table/);
  });

  it("reads only ELF .lith_manifest and Mach-O __LITH,__manifest; manifest-like bytes in other members and sections do not count", () => {
    const decoy = enc(`${runtimeRow("decoy")}\n{"k":"link","os":"macos","lib":"decoy"}\n`);
    const a = ar([
      { name: "__.SYMDEF", data: decoy },
      { name: "a.o", data: elf([{ name: ".rodata", data: decoy }, { name: ".lith_manifest", data: enc('{"k":"link","os":"linux","lib":"m"}\n') }]) },
      { name: "long-member-name.o", bsd: true, data: macho([
        { seg: "__TEXT", sect: "__cstring", data: decoy },
        { seg: "__LITH", sect: "__manifest", data: enc('{"k":"link","os":"macos","framework":"Security"}\n{"k":"link","os":"linux","lib":"m"}\n') },
      ]) },
    ]);
    assert.deepEqual(archiveMembers(a).map((m) => m.name), ["__.SYMDEF", "a.o", "long-member-name.o"]);
    const rows = archiveManifest(a, "t.a");
    assert.deepEqual(rows, [{ k: "link", os: "linux", lib: "m" }, { k: "link", os: "macos", framework: "Security" }]);
    assert.equal(objectSection(archiveMembers(a)[1].data, "", ".rodata").length, decoy.length);
  });

  it(`readLiblithManifest: runtime lines come only from the manifest section; without it, it errors and does not "find" one in the string pool`, () => {
    const decoyOnly = ar([{ name: "x.o", data: elf([{ name: ".rodata", data: enc(`${runtimeRow("x86_64-unknown-linux-gnu")}\n`) }]) }]);
    assert.throws(() => readLiblithManifest(decoyOnly, "t.a"), /has no runtime in it/);
    const good = ar([{ name: "rt.o", data: elf([{ name: ".lith_manifest", data: enc(`${runtimeRow("x86_64-unknown-linux-gnu")}\n{"k":"link","os":"linux","lib":"dl"}\n`) }]) }]);
    const m = readLiblithManifest(good, "t.a");
    assert.equal(m.pointerWidth, 64);
    assert.equal(m.triple, "x86_64-unknown-linux-gnu");
    assert.equal(m.layoutHash, BigInt("0x" + LAYOUT_HASH[64]));
    assert.deepEqual(m.links, [{ os: "linux", lib: "dl", framework: undefined }]);
  });

  it("bad archives and bad manifest lines fail loudly", () => {
    assert.throws(() => archiveMembers(enc("not an archive")), /not an ar archive/);
    const truncated = ar([{ name: "a.o", data: enc("xxxx") }]).subarray(0, 30);
    assert.throws(() => archiveMembers(truncated), /truncated/);
    const bad = ar([{ name: "a.o", data: elf([{ name: ".lith_manifest", data: enc("{not json}\n") }]) }]);
    assert.throws(() => archiveManifest(bad, "t.a"), /manifest row of t\.a\(a\.o\) is not JSON/);
  });
});

it("hot capability comes only from the archive producer's feature row", () => {
  for (const hot of [false, true]) {
    const rows = runtimeRow("aarch64-unknown-linux-gnu") + "\n" + (hot ? '{"k":"feature","crate":"lith","name":"hot"}\n' : '');
    const bytes = ar([{ name: "rt.o", data: elf([{ name: ".lith_manifest", data: enc(rows) }]) }]);
    assert.equal(readLiblithManifest(bytes, hot ? "arbitrary.a" : "lapis/liblith.a").hot, hot);
  }
});

it("decodeSymbolIndex handles pooled Node Buffer slices with non-zero byteOffset", () => {
  const encoded = encodeSymbolIndex([
    { name: "m0.o", defined: ["alpha", "beta"], undefined: ["gamma"] },
    { name: "m1.o", defined: ["gamma"], undefined: [] },
  ]);
  const slab = Buffer.alloc(encoded.byteLength + 64, 0xaa);
  slab.set(encoded, 24);
  const pooledView = slab.subarray(24, 24 + encoded.byteLength);
  assert.equal(pooledView.byteOffset, 24);
  const idx = decodeSymbolIndex(pooledView, "pooled.idx");
  assert.equal(idx.members, 2);
  assert.equal(idx.find(enc("alpha")), 0);
  assert.equal(idx.find(enc("gamma")), 1);
  assert.deepEqual([...idx.references(0)].map(idx.name), ["gamma"]);
});
