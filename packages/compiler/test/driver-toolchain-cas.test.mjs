import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { objectSection, memberManifest } from "../src/driver/toolchain/archive.ts";
import { flavorVariants, selectSlots, variantKeys } from "../src/driver/toolchain/cas/slots.ts";
import { archiveBuild, partition, replacements, shareGenerics, standardSlots } from "../../../tools/build/liblith-cas.mjs";

test("plain and inspect resolve exactly one physical provider per reachable slot", () => {
  const slots = standardSlots("linux", { media: { requires: ["core"], provides: ["codec"], always: false } });
  const plain = Object.fromEntries(Object.keys(slots).map(k => [k, k]));
  const inspect = { ...plain, core: "hooks", "lapis-core": "hooks too", mysql: "different", "dev-inspect": "inspector" };
  const replace = replacements(plain, inspect);
  const flavors = { plain: { replace: {}, add: [] }, inspect: { replace, add: ["dev-inspect"] } };
  assert.equal(replace.core, "core-inspect");
  assert.equal(replace.mysql, "mysql-inspect");
  // The bytes alone decide: every slot whose digest is the same is shared, the core slots included.
  assert.deepEqual(Object.keys(replace).sort(), ["core", "lapis-core", "mysql"]);
  assert.deepEqual(replacements(plain, { ...plain, "dev-inspect": "inspector" }), {});
  for (const [slot, key] of Object.entries(replace)) slots[key] = slots[slot];
  slots["dev-inspect"] = { requires: ["core"], provides: [], always: false };
  for (const db of [[], ["sqlite"], ["postgres"], ["mysql"], ["sqlite", "postgres", "mysql"]]) {
    const needs = db.map(d => "lith:native:db_" + d);
    assert.deepEqual(selectSlots(slots, flavors, needs, "plain"), ["vendor", "core", ...db]);
    assert.deepEqual(selectSlots(slots, flavors, needs, "inspect"),
      ["vendor", "core-inspect", ...db.map(k => replace[k] ?? k), "dev-inspect"]);
  }
  // Slots the link closure requires (intl provides no module key) map to the flavor's physical shard.
  assert.deepEqual(slots.intl.provides, []);
  assert.deepEqual(selectSlots(slots, flavors, [], "plain", ["intl"]), ["vendor", "core", "intl"]);
  assert.deepEqual(selectSlots(slots, flavors, [], "inspect", ["mysql"]), ["vendor", "core-inspect", "mysql-inspect", "dev-inspect"]);
  const provider = Object.keys(plain).find(k => slots[k].requires.length === 2);
  const host = slots[provider].requires[1];
  assert.deepEqual(selectSlots(slots, flavors, ["codec", ...slots[provider].provides], "inspect"),
    ["vendor", "core-inspect", provider + "-inspect", host, slots[host].requires[1], "media", "dev-inspect"]);
  assert.throws(() => selectSlots(slots, { ...flavors, inspect: { replace: { core: "mysql" }, add: ["dev-inspect"] } }, [], "inspect"), /invalid replacement/);
  assert.throws(() => replacements(inspect, plain), /missing inspect/);
});

test("no unowned or duplicate archive member falls into core", () => {
  const member = { name: "a.o", data: Buffer.of(42) };
  const id = "a.o:" + createHash("sha256").update(member.data).digest("hex");
  const owners = new Map([[id, "core"]]);
  assert.throws(() => partition([member], new Map(), { core: {} }), /unclassified/);
  assert.throws(() => partition([member, member], owners, { core: {} }), /duplicate/);
});

test("AMD64 and ARM64 COFF and BigObj validate manifest and bitcode ranges", () => {
  for (const machine of [0x8664, 0xaa64]) for (const big of [false, true]) {
    const start = big ? 56 : 20;
    const row = '{"k":"inline","sym":"hot"}\n';
    const data = Buffer.alloc(start + 80 + row.length + 2);
    if (big) {
      data.writeUInt32LE(0xffff0000);
      data.writeUInt16LE(2, 4);
      data.write("c7a1bad1eebaa94baf20faf66aa4dcb8", 12, "hex");
      data.writeUInt32LE(2, 44);
    } else data.writeUInt16LE(2, 2);
    data.writeUInt16LE(machine, big ? 6 : 0);
    data.write(".lith_m", start);
    data.writeUInt32LE(row.length, start + 16);
    data.writeUInt32LE(start + 80, start + 20);
    data.write(".llvmbc", start + 40);
    data.writeUInt32LE(2, start + 56);
    data.writeUInt32LE(start + 80 + row.length, start + 60);
    data.write(row + "BC", start + 80);
    assert.equal(objectSection(data, "", ".llvmbc").toString(), "BC");
    assert.deepEqual(memberManifest([{ name: "sample.obj", data }], "sample.lib"), [JSON.parse(row)]);
    assert.throws(() => objectSection(data.subarray(0, -1), "", ".llvmbc"), /passes/);
    data.writeUInt32LE(1, start + 20);
    assert.throws(() => objectSection(data, "", ".lith_m"), /COFF/);
  }
});

test("a generic used outside its provider closure moves once, dependencies stay local", () => {
  const plan = standardSlots("linux", { media: { requires: ["codec"] }, codec: { requires: ["core"] } });
  const groups = new Map(Object.keys(plan).map(key => [key, []]));
  const shared = { name: "shared.o", data: "sort" };
  const helper = { name: "small.o", data: "small" };
  const local = { name: "local.o" };
  groups.get("intl").push(shared, helper);
  groups.get("codec").push(local);
  groups.get("media").push({ name: "gui.o" });
  const sort = "_RINvNtNtNtCshiPYWZlgw4C_4core5slice4sort8unstable7ipnsortjNvYjNtNtB8_3cmp10PartialOrd2ltECsIlfQbsBqbZ_9lith_intl";
  const grow = "_RNvMs4_NtCsetpYa8dDGBq_5alloc7raw_vecINtB5_6RawVecTReNtNtB7_6string6StringEE8grow_oneCsdhUaKsDzExt_5codec";
  const small = sort.replace("7ipnsort", "5small");
  shareGenerics(groups, plan, [
    "a[small.o]: " + small + " T 0 c",
    "a[shared.o]: " + small + " U 0 0",
    "a[shared.o]: " + sort + " T 0 a",
    "a[local.o]: " + grow + " T 0 b",
    "a[gui.o]: " + sort + " U 0 0",
    "a[gui.o]: " + grow + " U 0 0",
    "a[local.o]: " + sort + " U 0 0",
  ].join("\n"), data => data === "sort"
    ? "RELOCATION RECORDS FOR [.text." + sort + "]:\n0000 R_AARCH64_JUMP26 .text._Rlocal\n" +
      "RELOCATION RECORDS FOR [.text._Rlocal]:\n004c R_AARCH64_JUMP26 " + small : "");
  assert.deepEqual(groups.get("vendor"), [shared, helper]);
  assert.deepEqual(groups.get("intl"), []);
  assert.deepEqual(groups.get("codec"), [local]);
});

test("flavor variants come from the manifest's flavors, not from slot names", () => {
  const flavors = { plain: { replace: {}, add: [] },
    inspect: { replace: { core: "core-inspect", intl: "intl-inspect" }, add: ["dev-inspect"] } };
  assert.deepEqual([...flavorVariants(flavors, "inspect")].sort(), ["core-inspect", "dev-inspect", "intl-inspect"]);
  assert.deepEqual([...variantKeys(flavors)].sort(), ["core-inspect", "dev-inspect", "intl-inspect"]);

  // selectSlots obeys arbitrary physical variant names declared in flavors[flavor].replace and add
  const customSlots = {
    vendor: { always: true, requires: [], provides: [] },
    core: { always: true, requires: ["vendor"], provides: [] },
    core_custom: { always: true, requires: ["vendor"], provides: [] },
    extra_probe: { always: false, requires: ["core"], provides: [] },
  };
  const customFlavors = {
    plain: { replace: {}, add: [] },
    inspect: { replace: { core: "core_custom" }, add: ["extra_probe"] },
  };
  assert.deepEqual(selectSlots(customSlots, customFlavors, [], "inspect"), ["vendor", "core_custom", "extra_probe"]);
});

test("inspect-zero and a nested shard factory share the production flags", () => {
  const target = "aarch64-unknown-linux-gnu";
  const { args, env } = archiveBuild(target);
  assert.ok(args.includes("--locked"));
  assert.ok(args.some(arg => arg.includes("-Zshare-generics=no")));
  for (const key of ["CFLAGS", "CXXFLAGS"]) {
    const old = process.env[key];
    try {
      process.env[key] = env[key];
      assert.equal(archiveBuild(target).env[key], env[key]);
    } finally {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    }
  }
});

test("the two flavors differ in where they build and in LITH_INSPECT, not in what Cargo is told", () => {
  const plain = archiveBuild("aarch64-unknown-linux-gnu"), inspect = archiveBuild("aarch64-unknown-linux-gnu", undefined, true);
  assert.deepEqual(inspect.args, plain.args);
  assert.equal(inspect.env.CARGO_TARGET_DIR, plain.env.CARGO_TARGET_DIR + "-inspect");
  assert.deepEqual([plain.env.LITH_INSPECT, inspect.env.LITH_INSPECT], [undefined, "1"]);
});
