// Every check of the repository, one row per suite, in the order they run: what builds comes before what uses it. A new suite is a
// new row here and nowhere else. gates.mjs runs the rows, scope.mjs finds which a change concerns, tools/ci/plan.mjs puts them on machines.
//
//   id      <area>/<name>, what `--step` and `--explain` speak of
//   job     the task of the continuous integration that runs it, by the name that is read there. Suites of a job share what they build first
//   proves  what a green run says
//   when    check (each time, a few seconds), mr (before a merge), daily or release; each includes those before it
//   needs   what has to be built or installed. Built here: runtime, lith. A machine has, or an action installs: llvm,
//           lean, browser, qemu-arm, dbus, android-sdk, android-emulator (a booted one, and the runtime for it),
//           windows-target (what Rust has for programs of Windows), desktop-services (display and desktop services that a test starts privately), counters (the processor counts instructions for us), desktop (a real session), windows. A suite runs
//           where all of it is (MACHINES)
//
// and one entry, which leads to what runs and to all that it reads (inputs.mjs):
//
//   tests   the Node test files, one process each (suites/node.mjs)
//   script  a program, with `args` and `env` made from the context of the run. Exit code 2: it could not run here
//   body    a module of suites/ whose `suites[id]` runs it
//
// Rarely:
//
//   reads   inputs that neither imports nor names in the sources lead to: all that a body starts, and paths put together at run time.
//           `apart`: nodes of the graph that are not followed, and why. REPOSITORY: every file, so each change runs the suite
//   own     no other suite has its test files, whatever the pattern of that one says
//   single  its test files run one at a time, each with all the cores
//   cores   more would not be used; `lease`: "own" when the script asks for it itself
import { verifying } from "../lib/verify.mjs";

/** What the tests of the selection read. It is no node of the graph, or every file would count as read by a suite. */
export const REPOSITORY = "the whole repository";
const BUILT = ["runtime", "lith", "llvm"];
const row = (id, job, proves, entry, more = {}) => ({ id, job, proves, needs: [], when: "mr", ...entry, ...more });
const check = (name, proves) => row("check/" + name, "checks", proves, { body: "tools/gates/suites/checks.mjs" }, { when: "check" });
const inPackages = (...names) => ({ tests: new RegExp(`^packages/(?:${names.join("|")})/`) });
const inCompiler = name => ({ tests: new RegExp(`^packages/compiler/test/${name}\\.test\\.`) });

/** What the machines of the continuous integration have, or get from an action. What none has runs on machines of ours. */
export const MACHINES = {
  "linux-x64": ["llvm", "lean", "browser", "qemu-arm", "dbus", "android-sdk", "desktop-services", "android-emulator", "windows-target"],
  "linux-arm64": ["llvm", "lean", "browser", "dbus", "android-sdk", "desktop-services"],
  "macos-arm64": ["llvm", "browser", "dbus", "android-sdk", "desktop-services"],
};

/**
 * What runs together where machines are few (a job for each entry, of the `job`s of the rows). GitHub gives up a job that has had no
 * machine for 15 minutes, and there are few Macs: their jobs are few and long, and run one at a time (daily.yml). Drop it when they are plentiful.
 */
export const TOGETHER = {
  "macos-arm64": {
    "compiler": ["compiler units and debugger", "corpus", "end-to-end", "driver", "bootstrap"],
    "runtime, apps, packages and tools": ["rust", "std, data and tools", "lapis", "product", "platform packages", "stress and soak"],
    "single corpus and Lapis programs": ["single corpus", "lapis daily"],
    "fuzz development builds and the front end": ["fuzz development builds and the front end"],
    "fuzz release builds": ["fuzz release builds"],
    "release corpus": ["release corpus"],
  },
};

const CLEANUP = {
  "layer-deps": "no package imports a layer above it",
  "no-string-errno": "errors are not told apart by message text",
  "rust-sync": "Rust lists that have to agree with TypeScript do",
  "config-and-env-sync": "environment variables and settings are documented and read in one place",
};
/** What `lake build` takes. */
const MODEL = ["formal/LithFormal/", "formal/LithFormal.lean", "formal/lakefile.toml", "formal/lake-manifest.json", "formal/lean-toolchain"];
const verified = verifying(["hir", "mir"]);
const corpus = (...mode) => ({ script: "tools/corpus-run.mjs", args: ({ threads }) => [...mode, "--check", "--listed", "--jobs", String(threads)], env: verified });
/** The same programs in both rows. Each build is compared with Node by itself, so that two machines can share the work. */
const fuzz = mode => ({ script: "tools/fuzz/fuzz-mir.mjs", args: ({ threads, tier }) => ["--modes", mode, "--seeds", tier === "release" ? "10000" : "2000", "--jobs", String(threads)], env: verified });
const webPlatform = mode => ({ script: "tests/wpt/temporal/run-corpus.mjs", args: () => ["--mode", mode] });

export const SUITES = [
  // ---- Nothing is compiled ----
  ...Object.entries(CLEANUP).map(([name, proves]) => check(name, proves)),
  check("system-declarations", "the declarations of lith:internal:system are those of the archive, where there is one"),
  check("formal-stamp", "the generated ABI files are those of the Lean model"),
  check("test-discovery", "every tracked test file is in exactly one suite"),
  check("inputs", "every tracked file is read by a suite, or named as read by none"),
  check("workspace-links", "the workspace packages are linked into node_modules"),
  check("oxlint", "lint"),
  check("tsc", "the sources type check"),
  check("docs", "documents link to what exists"),
  check("std-bindings", "bindings of the standard library are current"),
  check("sab-generated", "generated shared-buffer layouts and Lapis wire constants are current"),
  check("checker-generated", "generated checker tables are current"),
  check("unsafe-boundary", "unsafe Rust stays in the named modules"),
  check("file-size", "no source file over 2000 lines"),
  check("rt-entries", "runtime entries are declared once"),
  check("no-core-json", "the compiler core hands no data through JSON"),
  check("web-graph", "a bundler for the browser reaches no macro"),
  check("no-compiler-ffi-imports", "the compiler and std do not import lith:ffi"),
  check("boundaries", "packages import only what they may"),
  check("capability-platforms", "the platform table matches the code and public packages list their gaps"),
  check("dbus-descriptions", "D-Bus descriptions are complete"),
  check("lapis-ratchet", "driver and host do not know Lapis"),
  check("object-isolate", "object code does not read the current isolate"),
  check("passlist-history", "no program left a list of passing programs without a record"),
  check("corpus-reference", "expected outputs are those of the reference"),
  check("no-decl-path-parsing", "no decision is made by taking declaration paths apart"),
  check("emit-abi-literals", "the emitter takes layout numbers from lith-abi"),
  check("type-entry-parity", "type entries agree between their readers"),
  check("formal-owned", "files owned by the formal model are untouched by hand"),
  check("privileged-surface", "the privileged surface is the reviewed one"),
  check("std-top-level-let", "no new mutable top-level state in std"),
  check("repo-boundary", "no import leaves the repository"),

  // ---- Before a merge ----
  // Its stamps and the callers of the generated files are check/formal-stamp, for every change: they read all sources
  row("lean/proofs", "lean", "the Lean proofs of ABI, types and certificates, and their canaries", { body: "tools/gates/suites/lean.mjs" },
    { needs: ["lean"], reads: ["formal/", "formal/check.sh"], apart: ["run:formal/canaries/guard.sh", "run:formal/stamp.mjs", "run:formal/consumers.mjs", "project:packages/compiler/", "project:packages/compiler/src/", "project:packages/std/", "project:packages/std/macros/"] }),
  row("rust/clippy", "rust", "clippy on the Rust workspace", { body: "tools/gates/suites/rust.mjs" }, { reads: ["crates/", "clippy.toml", "crates/lith-checker/"] }),
  // not links: that and what programs do there is product/windows, which no machine of the continuous integration runs
  row("rust/windows", "rust", "the crates with code for Windows compile for it", { script: "tools/platform-env/windows-check.sh" }, { needs: ["llvm", "windows-target"], reads: ["crates/"] }),
  row("rust/checker", "rust", "cargo tests of the checker", { body: "tools/gates/suites/rust.mjs" }, { reads: ["crates/lith-checker/", "tsrs/", "packages/compiler/src/fe/spec/package-manifest.ts"] }),
  row("build/runtime", "build", "the command line runtime builds without Lapis", { body: "tools/gates/suites/builds.mjs" }, { reads: ["runtime"] }),
  row("build/runtime-lapis", "build", "the Lapis runtime shards build", { body: "tools/gates/suites/builds.mjs" }, { reads: ["runtime"] }),
  row("build/lith", "build", "the previous generation builds the compiler of this checkout", { body: "tools/gates/suites/builds.mjs" }, { needs: ["runtime", "llvm"], reads: ["lith", "lith:sources"] }),
  row("build/internal-system", "build", "the declarations read from the runtime are current", { script: "tools/gen.mjs", args: () => ["--only", "internal-system", "--check"] }, { needs: ["runtime"], reads: ["runtime"] }),
  row("compiler/checker-module", "compiler units and debugger", "the native checker writes the TIR the Node host writes", { body: "tools/gates/suites/builds.mjs" }, { needs: BUILT, reads: ["lith", "lith:sources"] }),
  row("lean/types", "std, data and tools", "the type operations agree with the model", { body: "tools/gates/suites/lean.mjs" }, { needs: ["lean", ...BUILT], reads: [...MODEL, "tools/corpus/check-corpus.mjs", "tests/trace/", "lith"] }),
  row("compiler/ir-spine", "corpus", "fixed programs lower to the recorded IR", { script: "tools/ir-spine.mjs", args: () => ["--check"], env: verified }, { needs: BUILT, reads: ["tests/spine/"] }),
  row("std/corpus", "corpus", "the standard library compiles and behaves as recorded", { script: "tools/corpus/std-corpus.mjs" }, { needs: BUILT, cores: 4 }),
  row("compiler/std-reachability", "compiler units and debugger", "a program links only the std it reaches", inCompiler("e2e-std-reachability"), { needs: BUILT }),
  row("compiler/u8-hot", "compiler units and debugger", "typed array access stays fast", inCompiler("e2e-typed-access"), { needs: BUILT }),
  row("compiler/int32-hot", "compiler units and debugger", "int32 arithmetic stays fast", inCompiler("e2e-int32-hot"), { needs: BUILT }),

  // the groups of packages and features are found in the workspace (suites/cargo.mjs); each needs its row
  ...["default", "members", "api-tests", "rt", "loom"].map(name => row("rust/" + name, "rust", `cargo tests, ${name}`, { body: "tools/gates/suites/cargo.mjs" }, { reads: ["crates/"] })),
  row("rust/napi-addons", "rust", "the N-API addons of the tests of lith-core", { body: "tools/gates/suites/cargo.mjs" }, { reads: ["crates/lith-core/tests/napi-addons/", "crate:lith-core"] }),
  ...["runtime-all", "all"].map(name => row("rust/" + name, "rust", `cargo tests, features ${name}`, { body: "tools/gates/suites/cargo.mjs" }, { when: "daily", reads: ["crates/"] })),

  row("lean/admission", "std, data and tools", "guards admit what the model admits", { body: "tools/gates/suites/lean.mjs" }, { needs: ["lean", ...BUILT], reads: ["formal/canaries/guard.sh", "formal/canaries/GuardCases.lean", ...MODEL, "lith"] }),
  row("compiler/instructions", "compiler units and debugger", "instruction counts of fixed programs do not grow", { script: "tools/bench.mjs", args: () => ["--ratchet"] }, { needs: [...BUILT, "counters"], lease: "own" }),
  row("lapis/ir-audit", "lapis", "no new allocation or escape in the Lapis IR", { script: "tools/lapis/lapis-ir-audit.mjs", args: () => ["--escape", "--check", "--baseline", "tools/lapis/ir-audit-baseline.json"] }, { needs: BUILT }),

  row("compiler/e2e", "end-to-end", "compiled programs behave as recorded", { tests: /^packages\/compiler\/test\/e2e-/ }, { needs: BUILT }),
  row("compiler/driver", "driver", "projects, caches, linking and watching", { tests: /^packages\/compiler\/test\/driver-/ }, { needs: BUILT }),
  row("compiler/fe", "compiler units and debugger", "the front end: TIR to HIR, diagnostics, incremental results", { tests: /^packages\/compiler\/test\/fe-/ }, { needs: BUILT }),
  row("compiler/backend", "compiler units and debugger", "MIR, emit, HIR, resolution and the other compiler units", { tests: /^packages\/compiler\/test\/(?!e2e-|driver-|fe-)/ }, { needs: [...BUILT, "android-sdk"] }),
  row("std/node", "std, data and tools", "the standard library's Node tests", inPackages("std"), { needs: BUILT }),
  row("lapis/node", "lapis", "Lapis runtime, kit, editor, JSX compiler, renderer and i18n", { tests: /^(?:packages\/(?:lapis|lapis-kit|lapis-editor|lapis-compiler|lapis-primitives|lapis-capability-types|i18n)|crates\/lapis)\// }, { needs: [...BUILT, "browser"] }),
  row("packages/data", "std, data and tools", "database, web and image packages", inPackages("db", "web", "image"), { needs: BUILT }),
  // check.yml runs it for every pull request, after the light checks
  row("tools/selection", "checks", "a change runs what reads it", { tests: /^tools\/test\/gates-(?:scope|base)\.test\./ }, { reads: [REPOSITORY] }),
  row("tools/node", "std, data and tools", "hosts, LLVM bindings, build tools and the gates themselves", { tests: /^(?:tools\/(?!test\/gates-(?:scope|base)\.)|packages\/(?:host-node|host-native|llvm)\/)/ }, { needs: BUILT }),

  row("compiler/cache-verify", "corpus", "cached results equal fresh ones", { body: "tools/gates/suites/cache-verify.mjs" }, { needs: BUILT, cores: 4, reads: ["tools/corpus-run.mjs"] }),
  row("compiler/corpus-dev", "corpus", "the trace corpus, development build in bundles, against Node", corpus("--bundled"), { needs: BUILT, reads: ["tests/trace/"] }),
  row("std/wpt-dev", "std, data and tools", "Web Platform Tests, development build", webPlatform("dev"), { needs: BUILT }),
  row("compiler/inspector", "compiler units and debugger", "debugging through the inspector", { tests: /^(?:packages\/compiler\/test\/inspector-record-e2e|tools\/test\/inspector-(?:debugger|session|network))\.test\./, body: "tools/gates/suites/inspector.mjs" },
    { needs: BUILT, cores: 8 }),

  row("product/npm-packages", "product", "the packed npm packages install into an empty project, and programs with them build", { script: "tools/ci/npm-try.mjs" }, { needs: BUILT }),
  row("product/crates", "product", "a runtime with native modules of its own, built with the packed crates, links into a program", { script: "tools/ci/crates-try.mjs" }, { needs: BUILT }),

  // ---- Daily ----
  row("packages/platform", "platform packages", "capability packages of the platforms", inPackages("app", "audio", "background", "bindgen-android", "bindgen-dbus",
    "bindgen-windows", "biometrics", "bluetooth", "browser", "calendar", "camera", "clipboard", "contacts", "device", "keychain", "location", "media-library",
    "nfc", "notifications", "os-tester", "passkeys", "picker", "play-billing", "sensors", "share", "shortcut", "speech", "storekit", "tray", "video", "webview"),
  { when: "daily", needs: [...BUILT, "dbus", "android-sdk", "desktop-services"] }),
  // the emulator has one screen
  row("packages/android", "android", "capability packages and Lapis on an Android emulator", { tests: /^packages\/(?:[^/]+\/test\/(?:scanner\.)?android(?:-(?:alarm|body|foreground|handles|jni|lock|permissions|rows))?|lapis\/test\/android\/[^/]+|compiler\/test\/driver-android-weave)\.test\./ },
    { when: "daily", needs: [...BUILT, "android-emulator"], own: true, single: true }),
  row("compiler/corpus-single", "single corpus", "the trace corpus, development build, each program compiled by itself and not in a bundle with others", corpus(), { when: "daily", needs: BUILT, reads: ["tests/trace/"] }),
  row("compiler/corpus-release", "release corpus", "the trace corpus, release build", corpus("--release"), { when: "daily", needs: BUILT, reads: ["tests/trace/"] }),
  row("std/wpt-release", "release corpus", "Web Platform Tests, release build", webPlatform("release"), { when: "daily", needs: BUILT }),
  row("compiler/bootstrap", "bootstrap", "three stages with the same bytes, and a moved prefix works", { body: "tools/gates/suites/builds.mjs" }, { when: "daily", needs: ["runtime", "llvm"], reads: ["lith", "lith:sources"] }),
  row("lapis/traces", "lapis daily", "Lapis UI programs render the recorded frames", { script: "tests/lapis-probe/run-traces.mjs" }, { when: "daily", needs: BUILT, reads: ["examples/"] }),
  row("product/linux-real", "platform packages", "Linux desktop services for real", { body: "tools/gates/suites/linux-real.mjs" }, { when: "daily", needs: [...BUILT, "desktop"], cores: 4, reads: ["tests/linux-env/", "tests/linux-env/real.sh"] }),
  row("product/installed-lapis", "lapis daily", "the Lapis template builds and runs on an installed toolchain", inCompiler("e2e-installed-lapis"), { when: "daily", needs: BUILT, limitMs: 3 * 60 * 60_000 }),
  row("lapis/editor-random", "lapis daily", "the editor under random edits", { body: "tools/gates/suites/whole-files.mjs" }, { when: "daily", needs: BUILT, reads: ["packages/lapis-editor/test/engine.test.mjs"] }),
  row("runtime/embedded32", "embedded", "32-bit embedded builds", { script: "tests/embedded32/run.sh" }, { when: "daily", needs: ["llvm", "qemu-arm"], reads: ["runtime"] }),
  row("compiler/fuzz-dev", "fuzz development builds and the front end", "random programs, development build, against Node", fuzz("dev"), { when: "daily", needs: BUILT }),
  row("compiler/fuzz-release", "fuzz release builds", "random programs, release build, against Node", fuzz("release"), { when: "daily", needs: BUILT }),
  row("compiler/gc-count", "stress and soak", "allocation counts do not grow", { script: "tools/gates/gc-count-gate.mjs" }, { when: "daily", needs: BUILT }),
  row("runtime/gc-sab", "stress and soak", "GC under shared-buffer stress", { script: "tools/stress/stress-gc-sab.mjs", args: () => ["--seeds", "0..3"] }, { when: "daily", needs: BUILT }),
  row("runtime/warm-check", "stress and soak", "a warm inspector session answers in time", { body: "tools/gates/suites/whole-files.mjs" }, { when: "daily", needs: BUILT, cores: 4, reads: ["tools/test/inspector-session.test.mjs"] }),
  row("runtime/hot-soak", "stress and soak", "many hot updates", { script: "tools/stress/hot-soak.mjs", args: ({ tier }) => [tier === "release" ? "10000" : "1000"] }, { when: "daily", needs: BUILT }),
  row("compiler/aliased-values", "fuzz development builds and the front end", "every value and container after an alias replaced it", { body: "tools/gates/suites/whole-files.mjs" }, { when: "daily", needs: BUILT, reads: ["packages/compiler/test/e2e-aliased-value.test.mjs"] }),
  row("compiler/fe-differential", "fuzz development builds and the front end", "incremental front end equals a fresh one", { body: "tools/gates/suites/whole-files.mjs" }, { when: "daily", needs: BUILT, reads: ["packages/compiler/test/fe-incremental-differential.test.mjs"] }),

  // ---- Before a release, and on Windows ----
  row("product/release-oci", "release", "the release layout of a toolchain", { script: "tools/build/release-oci.mjs", args: () => ["--check"] }, { when: "release", needs: ["runtime", "lith"] }),
  row("product/windows", "windows", "Windows integration", { body: "tools/gates/suites/windows.mjs" }, { needs: [...BUILT, "windows"], reads: ["tests/windows/"] }),
];

export const suiteById = id => SUITES.find(suite => suite.id === id);

const TIERS = ["check", "mr", "daily", "release"];
/** Whether `tier` runs a suite. */
export const inTier = (suite, tier) => TIERS.indexOf(suite.when) <= TIERS.indexOf(tier);

/** What a suite needs that no build of ours makes and `platform` does not have. */
export const missingOn = (suite, platform) => suite.needs.filter(need => !["runtime", "lith"].includes(need) && !MACHINES[platform].includes(need));

export function table() {
  const rows = [["id", "job", "when", "needs", "proves"], ...SUITES.map(suite => [suite.id, suite.job, suite.when, suite.needs.join(","), suite.proves])];
  const width = rows[0].map((_, i) => Math.max(...rows.map(cells => cells[i].length)));
  return rows.map(cells => cells.map((cell, i) => i === cells.length - 1 ? cell : cell.padEnd(width[i])).join("  ")).join("\n");
}
