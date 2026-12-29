// Windows only: proves dev (hot) build, `lith run` (dev + release), `lith watch --run` live hot reload
// (same-PID v1 -> v2 patch via lith_orc_remote.dll + Windows VirtualAlloc CodeArena + lith_hot_idle), and Intl via
// lith-intl-datagen.exe.
//   node tests/windows/dev-hot-run-watch.mjs
// Exit 0 only when every check ran and passed; off Windows it exits 2 with the reason (never a silent pass).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeLith } from "../../tools/lib/native-lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
if (process.platform !== "win32") {
  console.error("NOT-RUN: needs Windows");
  process.exit(2);
}

const env = { ...process.env, LITH_LLVM: process.env.LITH_LLVM ?? "C:\\lith-tools\\llvm\\bin" };
const prefix = join(LITH, "out", "toolchain", "x86_64-pc-windows-msvc");
const lithBin = nativeLith();
// every program gets a time limit: one that hangs would hang the whole gate
const RUN = { encoding: "utf8", timeout: 10 * 60_000 };
const lith = (args) => spawnSync(lithBin, args, { cwd: LITH, env, ...RUN });

let failed = 0, missing = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failed++;
};

const work = join(process.env.TEMP ?? ".", `lith-win-dev-hot-${process.pid}`);
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

try {
  // 1. dev build (no --release) + execution
  const devDir = join(work, "dev");
  mkdirSync(devDir, { recursive: true });
  writeFileSync(join(devDir, "package.json"), '{"name":"win-dev-test","type":"module"}\n');
  writeFileSync(join(devDir, "main.ts"), 'console.log("dev-hot-ok", 2 + 40);\n');
  const devExe = join(devDir, "dev.exe");
  const built = lith(["build", join(devDir, "main.ts"), "-o", devExe]);
  check("lith build (dev/hot) on Windows", built.status === 0 && existsSync(devExe), `rc=${built.status} ${built.stderr.trim().slice(0, 160)}`);
  const ran = built.status === 0 ? spawnSync(devExe, [], RUN) : { status: 1, stdout: "", stderr: "" };
  check("dev executable runs and prints expected output", ran.status === 0 && ran.stdout.trim() === "dev-hot-ok 42", JSON.stringify(ran.stdout.trim()));

  // 2. lith run (dev + release) with program arguments
  const runFile = join(devDir, "args.ts");
  writeFileSync(runFile, 'import { argv } from "lith:process";\nconsole.log("args:", argv.slice(2).join(","));\n');
  const runDev = lith(["run", runFile, "--", "alpha", "beta"]);
  check("lith run (dev) passes arguments", runDev.status === 0 && runDev.stdout.trim() === "args: alpha,beta", `rc=${runDev.status} ${JSON.stringify(runDev.stdout.trim())}`);
  const runRel = lith(["run", "--release", runFile, "--", "gamma", "delta"]);
  check("lith run (--release) passes arguments", runRel.status === 0 && runRel.stdout.trim() === "args: gamma,delta", `rc=${runRel.status} ${JSON.stringify(runRel.stdout.trim())}`);

  // 3. Intl via lith-intl-datagen.exe
  const datagenCandidates = [
    env.LITH_INTL_DATAGEN,
    join(prefix, "bin", "lith-intl-datagen.exe"),
    join(LITH, "target", "release", "lith-intl-datagen.exe"),
  ].filter(Boolean);
  const datagen = datagenCandidates.find((p) => existsSync(p));
  if (!datagen) {
    missing++;
    console.error("NOT-RUN: lith-intl-datagen.exe missing (run `node tools/lith-native.mjs prefix` or build -p lith-intl-datagen --release)");
  } else {
    const intlDir = join(work, "intl");
    mkdirSync(intlDir, { recursive: true });
    writeFileSync(join(intlDir, "package.json"), '{"name":"win-intl","type":"module","lith":{"locales":["en-US","de-DE"]}}\n');
    writeFileSync(join(intlDir, "main.ts"), 'console.log(new Intl.NumberFormat("de-DE").format(123456.78));\n');
    const intlRun = lith(["run", join(intlDir, "main.ts")]);
    check("Intl.NumberFormat builds and runs with lith-intl-datagen.exe", intlRun.status === 0 && intlRun.stdout.trim() === "123.456,78", `rc=${intlRun.status} ${JSON.stringify(intlRun.stdout.trim())}`);
  }

  // 4. lith watch --run live hot reload (same PID v1 -> v2)
  const watchDir = join(work, "watch");
  mkdirSync(watchDir, { recursive: true });
  const watchFile = join(watchDir, "main.ts");
  writeFileSync(join(watchDir, "package.json"), '{"name":"win-watch","type":"module"}\n');
  const makeSrc = (tag) => `import { pid } from "lith:process";\nfunction label(): string { return "${tag}"; }\nsetInterval(() => { console.log("TICK", pid, label()); }, 150);\n`;
  writeFileSync(watchFile, makeSrc("v1"));

  const child = spawn(lithBin, ["watch", "--run", watchFile], {
    cwd: LITH,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let ready = false;
  let edited = false;
  let applied = false;
  let pid1 = null;
  let pid2 = null;
  let stderrTail = "";
  const status = await new Promise((done) => {
    const timer = setTimeout(() => done("TIMEOUT"), 45_000);
    const finish = (s) => { clearTimeout(timer); done(s); };
    const maybeEdit = () => {
      if (ready && pid1 && !edited) {
        edited = true;
        writeFileSync(watchFile, makeSrc("v2"));
      }
    };
    child.stdout.on("data", (d) => {
      for (const line of d.toString("utf8").split(/\r?\n/)) {
        const m = /^TICK (\d+) (v\d+)$/.exec(line.trim());
        if (!m) continue;
        if (m[2] === "v1" && !pid1) { pid1 = m[1]; maybeEdit(); }
        else if (m[2] === "v2") { pid2 = m[1]; finish("OK"); }
      }
    });
    child.stderr.on("data", (d) => {
      const s = d.toString("utf8");
      stderrTail = (stderrTail + s).slice(-1200);
      if (s.includes("[hot-ready]")) { ready = true; maybeEdit(); }
      if (s.includes('"decision":"apply"')) applied = true;
    });
    child.on("close", (code) => finish(`EXITED:${code}`));
  });
  const closed = new Promise((r) => child.once("close", r));
  if (child.pid) spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  child.kill();
  await Promise.race([closed, new Promise((r) => setTimeout(r, 3000))]);
  check(
    "lith watch --run applies live hot patch in-place (same PID)",
    status === "OK" && applied && pid1 !== null && pid1 === pid2,
    `status=${status} applied=${applied} pid1=${pid1} pid2=${pid2}` + (status !== "OK" ? ` stderr=${stderrTail.slice(-300)}` : ""),
  );
} finally {
  try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
}
process.exit(failed > 0 ? 1 : missing > 0 ? 2 : 0);
