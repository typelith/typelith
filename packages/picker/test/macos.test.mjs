import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { buildProgram } from "../../compiler/test/support/build-program.mjs";

const repo = resolve(import.meta.dirname, "../../..");
const skip = process.platform === "darwin" ? false : "requires macOS";

function build(root, mode, exeName, options) {
  const project = join(root, "tsconfig.json"), exe = join(root, exeName);
  writeFileSync(project, JSON.stringify({
    extends: options.extends ?? join(repo, "packages/tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] },
    files: [options.main],
    ...(options.extends === undefined ? {} : { include: [] }),
  }));
  buildProgram(["--project", project, `--${mode}`, "-o", exe, "--jobs", "4"]);
  return exe;
}

function scratch(t) {
  const root = mkdtempSync(join(import.meta.dirname, ".e2e-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// The fixture contains cycles. Only descend into real directories.
function checkTemporaryFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    assert.ok(!entry.name.endsWith(".part"), join(dir, entry.name));
    if (entry.isDirectory()) checkTemporaryFiles(join(dir, entry.name));
  }
}

for (const mode of ["dev", "release"]) {
  test(`macOS picker bindings, cancelled requests and panel results (${mode})`, { skip }, async t => {
    const root = scratch(t);
    const exe = build(root, mode, "picker", { main: join(import.meta.dirname, "macos/picker-main.ts") });
    const dir = join(root, "files"), folder = join(dir, "Folder");
    mkdirSync(join(folder, "sub"), { recursive: true });
    writeFileSync(join(folder, "text"), "old");
    chmodSync(join(folder, "text"), 0o640);
    writeFileSync(join(dir, "100% #.txt"), "abc");
    writeFileSync(join(dir, "a.MP3"), "media");
    const alias = existsSync(join(dir, "folder"));
    if (!alias) {
      mkdirSync(join(dir, "folder"));
      writeFileSync(join(dir, "folder/text"), "outside");
    }
    for (const [name, target] of [["link", "text"], ["other", "../folder/text"], ["outside", "../a.MP3"],
      ["cycle", "."], ["sub/up", ".."], ["sub/inside", "../text"]]) symlinkSync(target, join(folder, name));
    const output = execFileSync(exe, [dir], { encoding: "utf8", timeout: 30_000 });
    assert.equal(output, [
      "cancel true true true true true true",
      "options UNSUPPORTED_OPTION UNSUPPORTED_OPTION UNSUPPORTED_OPTION",
      "wildcards public.image,public.movie,public.audio,public.text",
      "tags public.png,public.jpeg public.plain-text true",
      "files 2 100% #.txt text/plain 3 reopen abc abc abc",
      "read TOO_LARGE RangeError AbortError AbortError",
      "interrupted AbortError",
      "closed AbortError AbortError",
      "bad UNSUPPORTED_OPTION CORRUPT CORRUPT UNSUPPORTED_OPTION",
      "media audio/mpeg UNSUPPORTED_OPTION UNSUPPORTED_OPTION",
      "readonly PERMISSION_DENIED UNSUPPORTED_OPTION",
      `entries ${alias ? "link,other,sub,text" : "link,sub,text"} UNSUPPORTED_OPTION`,
      "directory closed AbortError",
      "pending inside old",
      "committed 6 edited",
      "beside 1 true",
      "save staged written", "",
    ].join("\n"));
    assert.equal(readFileSync(join(folder, "text"), "utf8"), "edited");
    assert.equal(statSync(join(folder, "text")).mode & 0o777, 0o640);
    assert.equal(readFileSync(join(folder, "draft\\name"), "utf8"), "direct");
    assert.equal(readFileSync(join(dir, "export"), "utf8"), "exported");
    assert.equal(existsSync(join(dir, "staged")), false);
    checkTemporaryFiles(dir);
  });
}

test("standalone macOS panels and sheets on a Lapis window", { skip }, async t => {
  build(scratch(t), "dev", "manual", {
    main: join(import.meta.dirname, "macos/manual.ts"), extends: resolve(import.meta.dirname, "../../../tests/lapis-probe/tsconfig.trace.json"),
  });
  t.skip("NOT RUN: macOS file panels require a person to choose and cancel");
});
