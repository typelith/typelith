// Every check of the repository, one row per suite. gates.mjs builds its steps from these rows, test-files.mjs files every Node
// test into one of them, and `gates.mjs --list` prints them. A new suite is a new row here and nowhere else.
//
//   id         <area>/<name>, what `--step` and `--explain` speak of
//   step       the gate step that runs it (several Node suites are parts of the step node-tests)
//   files      the Node test files of the suite
//   needs      what has to be built or installed: runtime, inspect-runtime, lith, llvm, lean, browser, qemu-arm, dbus,
//              android-sdk, checker-cache (out/checker of an earlier run), counters (the processor counts instructions for us)
//   domain     the part of scope.mjs that says whether a change concerns it (absent: never left out)
//   lane       core or lapis; absent: both
//   tier       pr, daily, release, or own (on machines of ours, no hosted runner)
//   platforms  where it runs
//   shards     the number of machines the continuous integration splits it over
//   alone      takes so long that a pull request gives it a job of its own
//   hosted     "daily": the continuous integration runs it once a day and not for a pull request
//   warm       compiles so much that main keeps the compile cache of each shard for pull requests
import { cleanupNames } from "./cleanup.mjs";

const ANY = ["linux-x64", "linux-arm64", "macos-arm64"];
const LINUX = ["linux-x64", "linux-arm64"];
const BUILT = ["runtime", "lith", "llvm"];

const row = (id, step, proves, more = {}) => ({ id, step, proves, needs: [], tier: "pr", platforms: ANY, shards: 1, ...more });
const check = (step, proves) => row("check/" + step, step, proves, { light: true });
/** A suite that is a part of the step node-tests. */
const node = (id, proves, files, more = {}) => row(id, "node-tests", proves, { files, needs: BUILT, domain: "tests", ...more });
const inPackages = (...names) => new RegExp(`^packages/(?:${names.join("|")})/`);

const CLEANUP = {
  "layer-deps": "no package imports a layer above it",
  "no-string-errno": "errors are not told apart by message text",
  "rust-sync": "Rust lists that have to agree with TypeScript do",
  "config-and-env-sync": "environment variables and settings are documented and read in one place",
};

export const SUITES = [
  // ---- Light gates: nothing is compiled ----
  ...cleanupNames.map(name => check(name, CLEANUP[name])),
  check("macro-keys", "the generated macro keys are those of their source"),
  check("formal-stamp", "the generated ABI files are those of the Lean model"),
  check("test-discovery", "every tracked test file is in exactly one suite"),
  check("workspace-links", "the workspace packages are linked into node_modules"),
  check("oxlint", "lint"),
  check("tsc", "the sources type check"),
  check("docs", "documents link to what exists"),
  check("std-bindings", "bindings of the standard library are current"),
  check("sab-generated", "generated shared-buffer layouts are current"),
  check("checker-generated", "generated checker tables are current"),
  check("unsafe-boundary", "unsafe Rust stays in the named modules"),
  check("file-size", "no source file over 2000 lines"),
  check("rt-entries", "runtime entries are declared once"),
  check("no-core-json", "the compiler core hands no data through JSON"),
  check("no-compiler-ffi-imports", "the compiler and std do not import lith:ffi"),
  check("boundaries", "packages import only what they may"),
  check("capability-platforms", "the table of the platforms is true, and only finished capability packages are public"),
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

  // ---- Heavy steps, in the order they run: what builds comes before what uses it ----
  row("lean/proofs", "formal-lean", "the Lean proofs of ABI, types and certificates, and their canaries", { needs: ["lean"], domain: "formal", lane: "core", platforms: LINUX }),
  row("rust/clippy", "cargo-clippy", "clippy on the Rust workspace", { domain: "cargo" }),
  row("build/runtime", "liblith", "the runtime builds", { domain: "tests" }),
  row("build/runtime-lapis", "liblith-lapis", "the Lapis runtime shards build", { domain: "lapis", lane: "lapis" }),
  row("build/lith", "lith-native", "the previous generation builds the compiler of this checkout", { needs: ["runtime", "llvm"], domain: "compiler", lane: "core" }),
  row("build/internal-system", "internal-system", "the declarations read from the runtime are current", { needs: ["runtime"], domain: "compiler", lane: "core" }),
  row("compiler/checker-module", "checker-module", "the native checker writes the TIR the Node host writes", { alone: true, needs: [...BUILT, "checker-cache"], domain: "compiler", lane: "core" }),
  row("lean/types", "compare-typs", "the type operations agree with the model", { needs: ["lean", "lith"], domain: "types", lane: "core", platforms: LINUX }),
  row("compiler/ir-spine", "ir-spine", "fixed programs lower to the recorded IR", { needs: BUILT }),
  row("std/corpus", "std-corpus", "the standard library compiles and behaves as recorded", { needs: BUILT, domain: "compiler", lane: "core" }),
  row("compiler/std-reachability", "std-reachability-canaries", "a program links only the std it reaches", { needs: BUILT, domain: "compiler", lane: "core", files: /^packages\/compiler\/test\/e2e-std-reachability\./ }),
  row("compiler/u8-hot", "u8-hot-canary", "typed array access stays fast", { needs: BUILT, domain: "compiler", lane: "core", files: /^packages\/compiler\/test\/e2e-typed-access\./ }),
  row("compiler/int32-hot", "int32-hot-canary", "int32 arithmetic stays fast", { needs: BUILT, domain: "compiler", lane: "core", files: /^packages\/compiler\/test\/e2e-int32-hot\./ }),

  // cargo steps are discovered from the workspace (test-files.mjs); each one found needs its row
  ...["default", "members", "api-tests", "rt", "loom"].map(name => row("rust/" + name, "cargo-test-" + name, `cargo tests, ${name}`, { cargo: true })),
  row("rust/napi-addons", "cargo-test-default:crates/lith-core/tests/napi-addons/Cargo.toml", "the N-API addons of the tests of lith-core", { cargo: true }),
  ...["inspect", "dispatch", "runtime-all", "all"].map(name => row("rust/" + name, "cargo-test-" + name, `cargo tests, features ${name}`, { cargo: true, tier: "daily" })),

  row("lean/admission", "guard-admission", "guards admit what the model admits", { needs: ["lean", ...BUILT], domain: "formal", lane: "core", platforms: LINUX }),
  row("compiler/instructions", "instruction-ratchet", "instruction counts of fixed programs do not grow", { needs: [...BUILT, "counters"], domain: "compiler", lane: "core", platforms: ["linux-x64"] }),
  row("lapis/ir-audit", "lapis-ir-audit", "no new allocation or escape in the Lapis IR", { needs: BUILT, domain: "lapis", lane: "lapis" }),

  // ---- The step node-tests, split by path ----
  node("compiler/e2e", "compiled programs behave as recorded", /^packages\/compiler\/test\/e2e-/, { shards: 4 }),
  node("compiler/driver", "projects, caches, linking and watching", /^packages\/compiler\/test\/driver-/, { shards: 3 }),
  node("compiler/fe", "the front end: TIR to HIR, diagnostics, incremental results", /^packages\/compiler\/test\/fe-/, { shards: 2 }),
  node("compiler/backend", "MIR, emit, HIR, resolution and the other compiler units", /^packages\/compiler\/test\/(?!e2e-|driver-|fe-)/),
  node("std/node", "the standard library's Node tests", inPackages("std")),
  node("lapis/node", "Lapis runtime, kit, editor, JSX compiler, renderer and i18n", /^(?:packages\/(?:lapis|lapis-kit|lapis-editor|lapis-compiler|lapis-primitives|lapis-capability-types|i18n)|crates\/lapis)\//, { needs: [...BUILT, "browser"], shards: 2, warm: true }),
  node("packages/data", "database, CRDT, HTTP/2 and 3, web and image packages", inPackages("db", "loro", "http", "web", "image"), { shards: 2 }),
  node("packages/platform", "capability packages of the platforms", inPackages("app", "audio", "background", "bindgen-android", "bindgen-darwin", "bindgen-dbus",
    "bindgen-windows", "biometrics", "bluetooth", "browser", "calendar", "camera", "clipboard", "contacts", "device", "keychain", "location", "media-library",
    "nfc", "notifications", "os-tester", "passkeys", "picker", "play-billing", "sensors", "share", "shortcut", "speech", "storekit", "tray", "video", "webview", "window"), { needs: [...BUILT, "dbus", "android-sdk"], hosted: "daily", shards: 2 }),
  node("tools/node", "hosts, LLVM bindings, build tools and the gates themselves", /^(?:tools\/|packages\/(?:host-node|host-native|llvm)\/)/),

  row("compiler/cache-verify", "cache-verify-canary", "cached results equal fresh ones", { alone: true, needs: BUILT, domain: "cache-verify", lane: "core" }),
  row("compiler/corpus-dev", "corpus-dev", "the trace corpus, development build, against Node", { needs: BUILT, domain: "compiler", lane: "core", shards: 4, warm: true }),
  row("std/wpt-dev", "wpt-corpus-dev", "Web Platform Tests, development build", { needs: BUILT, domain: "std-wpt", lane: "core" }),
  row("compiler/inspector", "inspector-e2e", "debugging through the inspector", { alone: true, needs: [...BUILT, "inspect-runtime"], domain: "inspect", lane: "core",
    files: /^(?:packages\/compiler\/test\/inspector-record-e2e|tools\/test\/inspector-(?:debugger|session|network))\.test\./ }),

  row("product/npm-packages", "npm-packages", "the packed npm packages install into an empty project, and programs with them build", { alone: true, needs: BUILT, domain: "npm" }),
  row("product/crates", "crates", "a native module built with the packed crates links into a program", { needs: BUILT, domain: "crates" }),

  // ---- Daily ----
  row("compiler/corpus-release", "corpus-release", "the trace corpus, release build", { needs: BUILT, lane: "core", tier: "daily", shards: 4 }),
  row("std/wpt-release", "wpt-corpus-release", "Web Platform Tests, release build", { needs: BUILT, lane: "core", tier: "daily" }),
  row("compiler/bootstrap", "bootstrap", "three stages with the same bytes, and a moved prefix works", { needs: ["runtime", "llvm"], lane: "core", tier: "daily" }),
  row("lapis/traces", "lapis-traces", "Lapis UI programs render the recorded frames", { needs: BUILT, lane: "lapis", tier: "daily" }),
  row("product/linux-real", "linux-real", "Linux desktop services for real", { needs: BUILT, tier: "own", platforms: LINUX }),
  row("product/installed-lapis", "installed-lapis", "the Lapis template builds and runs on an installed toolchain", { needs: BUILT, lane: "lapis", tier: "daily",
    files: /^packages\/compiler\/test\/e2e-installed-lapis\./ }),
  row("lapis/editor-random", "editor-random", "the editor under random edits", { needs: BUILT, lane: "lapis", tier: "daily" }),
  row("runtime/embedded32", "embedded32", "32-bit embedded builds", { needs: ["llvm", "qemu-arm"], lane: "core", tier: "daily", platforms: ["linux-x64"] }),
  row("compiler/fuzz-mir", "fuzz-mir", "random MIR programs", { needs: BUILT, lane: "core", tier: "daily", shards: 4 }),
  row("compiler/gc-count", "gc-count-ratchet", "allocation counts do not grow", { needs: BUILT, lane: "core", tier: "daily" }),
  row("runtime/gc-sab", "stress-gc-sab", "GC under shared-buffer stress", { needs: BUILT, lane: "core", tier: "daily" }),
  row("runtime/warm-check", "warm-check", "a warm inspector session answers in time", { needs: [...BUILT, "inspect-runtime"], lane: "core", tier: "daily" }),
  row("runtime/hot-soak", "hot-soak", "many hot updates", { needs: BUILT, lane: "core", tier: "daily" }),
  row("compiler/aliased-values", "aliased-values", "every value and container after an alias replaced it", { needs: BUILT, lane: "core", tier: "daily" }),
  row("compiler/fe-differential", "fe-differential", "incremental front end equals a fresh one", { needs: BUILT, lane: "core", tier: "daily" }),

  // ---- Before a release, and on Windows ----
  row("product/release-oci", "release-oci", "the release layout of a toolchain", { needs: ["runtime", "inspect-runtime", "lith"], lane: "core", tier: "release" }),
  row("product/windows", "windows-e2e", "Windows integration", { needs: BUILT, lane: "core", tier: "own", platforms: ["windows-x64"] }),
];

export const suiteById = id => SUITES.find(suite => suite.id === id);

export function table() {
  const rows = [["id", "tier", "needs", "platforms", "shards", "step", "proves"],
    ...SUITES.map(s => [s.id, s.tier, s.needs.join(","), s.platforms.join(","), String(s.shards), s.step, s.proves])];
  const width = rows[0].map((_, i) => Math.max(...rows.map(r => r[i].length)));
  return rows.map(r => r.map((cell, i) => i === r.length - 1 ? cell : cell.padEnd(width[i])).join("  ")).join("\n");
}
