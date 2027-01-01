// The programs the platform end-to-end tests build (packages/*/test/{android,linux,macos,windows}/*.ts) type-check against today's packages
// with the library a build for their platform uses. On a machine without the emulator, the desktop services or Windows those tests are
// NOT RUN and their programs were never compiled, so an import of something long deleted stayed unnoticed.
// The options are those of a build: a package that imports "./x.ts" is refused here as it is there.
import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { withTargetConfig } from "./support/libraries.mjs";
import { tsc } from "../../../tools/lib/tsc.mjs";

const packages = resolve(import.meta.dirname, "../..");
const lapis = join(packages, "lapis/types/generated");

// It uses the sealed @lapisui/core/native-test, which the sources of Lapis and not its declarations have: macos.test.mjs compiles it with its own tsconfig.
const OWN_CONFIG = new Set(["window/test/macos/headless.ts"]);

describe("platform end-to-end programs", { concurrency: 3 }, () => {
  for (const os of ["android", "linux", "macos", "windows"]) {
    test(`every ${os} program type-checks`, async () => {
      const programs = globSync(`*/test/${os}/*.{ts,tsx}`, { cwd: packages }).filter(f => !f.endsWith(".d.ts") && !OWN_CONFIG.has(f)).map(f => join(packages, f));
      assert.ok(programs.length > 5, `${programs.length} programs found`);
      const { stdout, code = 0 } = await withTargetConfig(import.meta.dirname, os, {
        extends: join(packages, "tsconfig/tsconfig.json"),
        compilerOptions: { target: "ESNext", module: "NodeNext", moduleDetection: "force", types: [], noEmit: true,
          skipLibCheck: true, jsx: "react-jsx", jsxImportSource: "@lapisui/core",
          // the harnesses hand lapis to the program, whether or not its package depends on it
          paths: { "@lapisui/core": [lapis + "/index.d.ts"], "@lapisui/core/*": [lapis + "/*.d.ts", lapis + "/*/index.d.ts"] } },
        files: programs,
      }, dir => tsc(["-p", dir]));
      assert.equal(code, 0, stdout);
    });
  }
});
