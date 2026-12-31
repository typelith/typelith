// h2spec (RFC 7540/7541 server conformance) against lith:http over TCP. Run h2spec-prepare.sh first.
//   node tools/ext-source/h2spec.mjs [--mode dev,release] [--sabotage]
// Both programs run in a namespace of their own: loopback only, an empty /home, an empty environment.
// --sabotage: the server closes every connection. The run has to complete with every case counted and turn red; the
// cases that "pass" against it prove nothing about the real server and are listed (report.vacuous).
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { locateLith, lithEnv } from "../corpus/lith.mjs";
import { fetchSource, root } from "./fetch.mjs";

const { values: args } = parseArgs({ options: { mode: { type: "string" }, sabotage: { type: "boolean" } } });
const { dir } = fetchSource("h2spec");
const h2spec = join(process.env.LITH_H2SPEC ?? join(process.env.HOME, ".cache/lith/test-sources/h2spec/bin/h2spec"));

/** Checks as the source has them: one per AddTestCase. */
let expected = 0;
for (const group of ["generic", "hpack", "http2"]) {
  for (const f of readdirSync(join(dir, "h2spec", group))) {
    if (f.endsWith(".go")) expected += readFileSync(join(dir, "h2spec", group, f), "utf8").split(".AddTestCase(").length - 1;
  }
}

const inner = `set -u
mount -t tmpfs none /home || exit 90
ip link set lo up || exit 91
cd "$1"
./server $2 > server.log 2>&1 &
pid=$!
for i in $(seq 100); do grep -q ready server.log && break; sleep 0.1; done
grep -q ready server.log || exit 92
timeout 600 ./h2spec -h 127.0.0.1 -p 18443 -o 2 -S -v -j junit.xml > h2spec.log 2>&1
echo "h2spec $?" > status
if kill -0 $pid 2>/dev/null; then echo alive >> status; kill $pid; else wait $pid; echo "server ended $?" >> status; fi
`;

function parse(xml) {
  const cases = [];
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attr = name => (new RegExp(`\\b${name}="([^"]*)"`).exec(m[1]) ?? [])[1] ?? "";
    const body = m[3] ?? "";
    cases.push({ id: attr("package"), name: attr("classname"),
      result: /<skipped\b/.test(body) ? "skipped" : /<(failure|error)\b/.test(body) ? "failed" : "passed",
      detail: body.replace(/\s+/g, " ").trim().slice(0, 600) });
  }
  return cases;
}

const lith = locateLith();
if (lith.problem !== undefined) throw Error(lith.problem);
const out = join(root, "out/ext-source/h2spec");
mkdirSync(out, { recursive: true });
const report = { source: "h2spec", commit: process.env.LITH_EXT_COMMIT, sabotage: !!args.sabotage, checks: expected, modes: {} };
let bad = false;
for (const mode of (args.mode ?? "dev,release").split(",")) {
  mkdirSync("/dev/shm/ts-http", { recursive: true });
  const work = mkdtempSync("/dev/shm/ts-http/h2spec-");
  try {
    execFileSync(lith.bin, ["build", "--project", join(root, "tests/ext/h2spec/server/tsconfig.json"), "--" + mode, "-o", join(work, "server")], { cwd: root, stdio: "inherit", env: lithEnv(lith) });
    copyFileSync(h2spec, join(work, "h2spec"));
    const r = spawnSync("unshare", ["-rnm", "sh", "-c", inner, "sh", work, args.sabotage ? "drop" : ""],
      { stdio: "inherit", env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C.UTF-8" }, timeout: 900000 });
    if (r.status !== 0) throw Error(`the isolated run exited ${r.signal ?? r.status}`);
    const read = f => readFileSync(join(work, f), "utf8");
    // the logs first: a run without a report still has to say why
    writeFileSync(join(out, mode + ".log"), read("h2spec.log"));
    writeFileSync(join(out, mode + ".server.log"), read("server.log"));
    if (!existsSync(join(work, "junit.xml"))) throw Error(`no report: ${read("status")}\n${read("h2spec.log").slice(-3000)}\nserver:\n${read("server.log").slice(-1500)}`);
    const cases = parse(read("junit.xml"));
    const count = result => cases.filter(c => c.result === result).length;
    const status = read("status").trim();
    const m = report.modes[mode] = { ran: cases.length, passed: count("passed"), failed: count("failed"), skipped: count("skipped"), status,
      failures: cases.filter(c => c.result !== "passed") };
    if (args.sabotage) m.vacuous = cases.filter(c => c.result === "passed").map(c => `${c.id} ${c.name}`);
    writeFileSync(join(out, mode + ".log"), read("h2spec.log"));
    writeFileSync(join(out, mode + ".server.log"), read("server.log"));
    writeFileSync(join(out, mode + ".junit.xml"), read("junit.xml"));
    const complete = cases.length === expected && m.skipped === 0 && status.endsWith("alive");
    const red = m.failed > 0 && cases.some(c => c.id.startsWith("generic") && c.result === "failed");
    const good = complete && (args.sabotage ? red : m.failed === 0);
    bad ||= !good;
    console.log(mode, JSON.stringify({ ...m, failures: undefined, vacuous: m.vacuous?.length, expected, verdict: !complete ? "unchecked" : args.sabotage ? (red ? "red" : "GREEN") : m.failed ? "failures" : "pass" }));
    for (const c of m.failures.slice(0, args.sabotage ? 0 : 40)) console.log(" ", c.result, c.id, c.name, c.detail.slice(0, 300));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
writeFileSync(join(out, (args.sabotage ? "sabotage" : "report") + ".json"), JSON.stringify(report, null, 1));
if (bad) process.exitCode = 1;
