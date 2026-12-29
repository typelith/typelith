// Debian 11, including kernel headers and the C++ headers/runtime used by native dependencies.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, readlinkSync,
  renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parse } from "../lib/cli.mjs";
import { linuxGnu } from "../../packages/compiler/src/driver/toolchain/toolchain.ts";

const base = "https://snapshot.debian.org/archive/debian/20240701T000000Z/";
const packages = {
  x86_64: [
    ["libgcc-10-dev","pool/main/g/gcc-10/libgcc-10-dev_10.2.1-6_amd64.deb","3b711374092b84e732c4e73cf33e02cff02e34a5f105eb6467de8d9038e4cd9d"],
    ["libgcc-s1","pool/main/g/gcc-10/libgcc-s1_10.2.1-6_amd64.deb","e478f2709d8474165bb664de42e16950c391f30eaa55bc9b3573281d83a29daf"],
    ["libstdc++-10-dev","pool/main/g/gcc-10/libstdc++-10-dev_10.2.1-6_amd64.deb","20b1f56863dcc5f187d6cb53b2aa6149bd013be4ec67e10c2c31a22fda619a01"],
    ["libstdc++6","pool/main/g/gcc-10/libstdc++6_10.2.1-6_amd64.deb","5c155c58935870bf3b4bfe769116841c0d286a74f59eccfd5645693ac23f06b1"],
    ["libc6","pool/main/g/glibc/libc6_2.31-13+deb11u10_amd64.deb","387b0ff08147f8bd9d83dfe9db0e4d39fef5f6d29700297acdd6a5711eb981a7"],
    ["libc6-dev","pool/main/g/glibc/libc6-dev_2.31-13+deb11u10_amd64.deb","a326ade1e1a2763012d8eb86f93702374ede357881e157edbd69be9a39a4af2e"],
    ["linux-libc-dev","pool/main/l/linux/linux-libc-dev_5.10.218-1_amd64.deb","d3eb6a0f27bc009efd6281208c534c7cfa45a0a1f726406e86401762362b7e08"],
  ],
  aarch64: [
    ["libgcc-10-dev","pool/main/g/gcc-10/libgcc-10-dev_10.2.1-6_arm64.deb","80fc73d339ada2e194175afe83cd89014565242153b6e3c2128849d8817da367"],
    ["libgcc-s1","pool/main/g/gcc-10/libgcc-s1_10.2.1-6_arm64.deb","e2fcdb378d3c1ad1bcb64d4fb6b37aab44011152beca12a4944f435a2582df1f"],
    ["libstdc++-10-dev","pool/main/g/gcc-10/libstdc++-10-dev_10.2.1-6_arm64.deb","cee7ca63613b50a8a51cc670db385c7e6d1181b72c94148fc8b7992e4570782d"],
    ["libstdc++6","pool/main/g/gcc-10/libstdc++6_10.2.1-6_arm64.deb","7869aa540cc46e9f3d4267d5bde2af0e5b429a820c1d6f1a4cfccfe788c31890"],
    ["libc6","pool/main/g/glibc/libc6_2.31-13+deb11u10_arm64.deb","fc98fcad48de0694e451c2749603a08cf56247ef67f1e0921f63ca81b6319692"],
    ["libc6-dev","pool/main/g/glibc/libc6-dev_2.31-13+deb11u10_arm64.deb","31f5206f1f5dac390e0ee89faa0a189c8389aeaadf50249b5006c08c87c41eb2"],
    ["linux-libc-dev","pool/main/l/linux/linux-libc-dev_5.10.218-1_arm64.deb","03770600fb89c7c65416b9b70922ad49cadf690629f4d49eda84623218524e73"],
  ],
};

function unpack(root, from, [name, path, sha256]) {
  const bytes = from !== undefined ? readFileSync(join(from, basename(path)))
    : execFileSync("curl", ["-fsSL", "--retry", "3", base + path], { maxBuffer: 64 << 20 });
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw Error("SHA-256 mismatch: " + path);
  const deb = join(dirname(root), name + ".deb");
  writeFileSync(deb, bytes);
  const input = execFileSync("ar", ["p", deb, "data.tar.xz"], { maxBuffer: 64 << 20 });
  execFileSync("tar", ["-xJf", "-", "-C", root, "--no-same-owner", "--exclude=./usr/share",
    "--exclude=./usr/bin", "--exclude=./sbin", "--exclude=./etc", "--exclude=./var"], { input });
}

function relocate(root, arch) {
  const links = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    const file = join(entry.parentPath, entry.name);
    links.push(file);
    const dest = readlinkSync(file);
    if (!dest.startsWith("/")) continue;
    unlinkSync(file);
    symlinkSync(relative(entry.parentPath, join(root, dest)), file);
  }
  // GCC also has development links to optional libraries, e.g. sanitizers.
  for (const file of links) if (!existsSync(file)) unlinkSync(file);
  for (const name of ["libc.so", "libm.so"]) {
    const file = join(root, "usr/lib", arch + "-linux-gnu", name);
    if (lstatSync(file).isSymbolicLink()) continue;
    const bytes = readFileSync(file);
    if (bytes[0] === 0x7f) continue;
    // GNU ld and lld both interpret =/… relative to --sysroot, even after moving the prefix.
    writeFileSync(file, bytes.toString().replace(/([\s(])\/(?=(?:usr\/)?lib)/g, "$1=/"));
  }
  const loader = linuxGnu(arch + "-unknown-linux-gnu").interpreter;
  if (!existsSync(join(root, loader))) throw Error("missing " + loader);
}

const { values, positionals: [arch, output, extra] } = parse(process.argv.slice(2), ["from"], []);
if (!Object.hasOwn(packages, arch) || !output || extra !== undefined)
  throw Error("usage: node tools/build/linux-sysroot.mjs <x86_64|aarch64> <dest> [--from <dir>]");
const dest = resolve(output);
mkdirSync(dirname(dest), { recursive: true });
using temp = mkdtempDisposableSync(join(dirname(dest), ".sysroot-"));
const root = join(temp.path, "root");
mkdirSync(root);
for (const pkg of packages[arch]) unpack(root, values.from, pkg);
relocate(root, arch);
renameSync(root, dest);
console.log(dest);
