// Autobahn testsuite against lith:http's upgradeWebSocket (server) and the global WebSocket (client). Run
// autobahn-prepare.sh first.
//   node tools/ext-source/autobahn.mjs [--mode dev,release] [--side server,client] [--sabotage]
// wstest is upstream code: it and our program run in a namespace of their own (loopback only, empty /home, /tmp and
// /dev/shm, empty environment, the wstest directory read-only).
// --sabotage: every echo is changed. The run has to complete with every case counted, and its echo cases turn red.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { locateLith, lithEnv } from "../corpus/lith.mjs";
import { root } from "./fetch.mjs";

const { values: args } = parseArgs({ options: { mode: { type: "string" }, side: { type: "string" }, sabotage: { type: "boolean" } } });
const env = process.env.LITH_AUTOBAHN ?? join(process.env.HOME, ".cache/lith/test-sources/autobahn/env");
// Messages over 1 MiB are over our limit (MAX_MESSAGE); 12 and 13 are permessage-deflate, which we do not have.
const CASES = ["1.*", "2.*", "3.*", "4.*", "5.*", "6.*", "7.*", "9.*", "10.*"];
const EXCLUDE = ["9.1.4", "9.1.5", "9.1.6", "9.2.4", "9.2.5", "9.2.6", "9.3.*", "9.4.*", "12.*", "13.*"];
const spec = { cases: CASES, "exclude-cases": EXCLUDE, "exclude-agent-cases": {} };

const inner = `set -u
env_dir=$1; work=$2; side=$3; arg=$4
mount -t tmpfs none /mnt && mkdir /mnt/env /mnt/work && mount --bind "$env_dir" /mnt/env && mount --bind "$work" /mnt/work || exit 90
mount -o remount,bind,ro /mnt/env || exit 90
mount -t tmpfs none /home && mount -t tmpfs none /tmp && mount -t tmpfs none /dev/shm || exit 90
ip link set lo up || exit 91
cd /mnt/work
wstest() { env -i PATH=/usr/bin:/bin HOME=/mnt/work PYTHONPATH=/mnt/env/site:/mnt/env/suite/autobahntestsuite /mnt/env/pypy/bin/pypy -s -u /mnt/env/wstest.py "$@"; }
env -i PATH=/usr/bin:/bin PYTHONPATH=/mnt/env/site:/mnt/env/suite/autobahntestsuite /mnt/env/pypy/bin/pypy -s /mnt/env/count.py spec.json > count || exit 92
if [ "$side" = server ]; then
  ./program $arg > program.log 2>&1 &
  pid=$!
  for i in $(seq 100); do grep -q ready program.log && break; sleep 0.1; done
  grep -q ready program.log || exit 93
  wstest -m fuzzingclient -s spec.json > wstest.log 2>&1; echo "driver $?" > status
  if kill -0 $pid 2>/dev/null; then echo alive >> status; kill $pid; else wait $pid; echo "program ended $?" >> status; fi
else
  wstest -m fuzzingserver -s spec.json > wstest.log 2>&1 &
  pid=$!
  for i in $(seq 300); do ss -ltn | grep -q ':9001 ' && break; sleep 0.1; done
  ./program $arg > program.log 2>&1; echo "driver $?" > status
  if kill -0 $pid 2>/dev/null; then echo alive >> status; kill $pid; else wait $pid; echo "wstest ended $?" >> status; fi
fi
`;

const lith = locateLith();
if (lith.problem !== undefined) throw Error(lith.problem);
const out = join(root, "out/ext-source/autobahn");
mkdirSync(out, { recursive: true });
const report = { source: "autobahn", commit: process.env.LITH_EXT_COMMIT, sabotage: !!args.sabotage, excluded: EXCLUDE, runs: {} };
let bad = false;
for (const mode of (args.mode ?? "dev,release").split(",")) {
  for (const side of (args.side ?? "server,client").split(",")) {
    mkdirSync("/dev/shm/ts-http", { recursive: true });
    const work = mkdtempSync("/dev/shm/ts-http/ws-");
    try {
      copyFileSync(join(root, "tests/ext/autobahn", side + ".ts"), join(work, "main.ts"));
      execFileSync(lith.bin, ["build", join(work, "main.ts"), "--" + mode, "-o", join(work, "program")], { cwd: root, stdio: "inherit", env: lithEnv(lith) });
      const own = side === "server"
        ? { outdir: "/mnt/work/reports", servers: [{ url: "ws://127.0.0.1:9001", agent: "lith" }] }
        : { outdir: "/mnt/work/reports", url: "ws://127.0.0.1:9001", webport: 0 };
      // a broken echo waits out every case timeout: the echo cases of group 1 are enough to see it turn red
      writeFileSync(join(work, "spec.json"), JSON.stringify({ ...spec, ...(args.sabotage && { cases: ["1.*"] }), ...own }));
      const r = spawnSync("unshare", ["-rnm", "sh", "-c", inner, "sh", env, work, side, args.sabotage ? "sabotage" : ""],
        { stdio: "inherit", env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C.UTF-8" }, timeout: 1500000 });
      const read = f => { try { return readFileSync(join(work, f), "utf8"); } catch { return ""; } };
      writeFileSync(join(out, `${side}-${mode}.wstest.log`), read("wstest.log").slice(-200000));
      writeFileSync(join(out, `${side}-${mode}.program.log`), read("program.log").slice(-200000));
      if (r.status !== 0) throw Error(`${side} ${mode}: the isolated run exited ${r.signal ?? r.status}\n${read("wstest.log").slice(-2000)}`);
      const expected = Number(read("count"));
      const index = JSON.parse(read(`reports/index.json`) || "{}").lith ?? {};
      const cases = Object.entries(index).map(([id, c]) => ({ id, behavior: c.behavior, close: c.behaviorClose, code: c.remoteCloseCode }));
      const failed = cases.filter(c => !["OK", "INFORMATIONAL", "NON-STRICT"].includes(c.behavior) || !["OK", "INFORMATIONAL"].includes(c.close));
      const tally = key => cases.reduce((t, c) => (t[c[key]] = (t[c[key]] ?? 0) + 1, t), {});
      const status = read("status").trim();
      const complete = expected > 0 && cases.length === expected && status.includes("alive");
      const red = failed.some(c => c.id.startsWith("1."));
      const verdict = !complete ? "unchecked" : args.sabotage ? (red ? "red" : "GREEN") : failed.length ? "failures" : "pass";
      bad ||= verdict !== "pass" && verdict !== "red";
      const sendThrew = read("program.log").split("\n").filter(l => l.startsWith("send threw: ")).length;
      report.runs[`${side}-${mode}`] = { expected, ran: cases.length, sendThrew, status, verdict, behavior: tally("behavior"), behaviorClose: tally("close"), failed };
      console.log(side, mode, JSON.stringify({ ...report.runs[`${side}-${mode}`], failed: failed.length }));
      for (const c of args.sabotage ? [] : failed.slice(0, 40)) console.log("  ", c.id, c.behavior, c.close, c.code);
      // the detailed report of every failed case, for attribution
      for (const c of args.sabotage ? [] : failed.slice(0, 40)) {
        try { copyFileSync(join(work, "reports", index[c.id].reportfile), join(out, `${side}-${mode}-${c.id}.json`)); } catch { /* none */ }
      }
    } finally { rmSync(work, { recursive: true, force: true }); }
  }
}
writeFileSync(join(out, (args.sabotage ? "sabotage" : "report") + ".json"), JSON.stringify(report, null, 1));
if (bad) process.exitCode = 1;
