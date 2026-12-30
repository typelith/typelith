// The "pass" judgment of corpus-run: exit status and output of one program against its expectation. Each dev program is its own process,
// so completed ≡ the process exited normally with the code of an ordinary end.
//
// Judging (outcome from the manifest row, see expectedOutcome in cases.mjs):
//   timeout / killed by a signal → fail.
//   ok: exit code 0, or the one of the manifest row (13: a top-level await that is never settled).
//   uncaught: exit code 1, stderr has a line /^Uncaught .*$/, and when the manifest row has uncaught that line equals it exactly.
//   guard: a lith check stops earlier than Node. The row's guard says where: exit code 1, the Uncaught line equals guard.uncaught, and stdout is exactly the first guard.stdout bytes of the expected stdout. Any other TypeError or position does not pass.
//   trap:<msg>: exit code 2, stderr has a line /^lith: trap:.*$/ containing <msg>.
//   Then stdout is byte-identical to the expected file. stderr is not compared apart from the two lines above; nothing is normalized (newlines, whitespace, colors).

import { existsSync, readFileSync } from "node:fs";

export function compareRun(c, expected, run) {
  const fail = (detail) => ({ pass: false, detail });
  if (run.timedOut) return fail(`timeout after ${run.timeoutMs} ms`);
  if (run.signal) return fail(`terminated by ${run.signal}`);
  const { code, stdout, stderr } = run;
  const row = c.row;
  const completed = code === (c.outcome === "ok" ? row?.exit ?? 0 : 0);
  const uncaught = /^Uncaught .*$/m.exec(stderr)?.[0];
  const trap = /^lith: trap:.*$/m.exec(stderr)?.[0];
  const reportMatches = row?.uncaught == null || uncaught === row.uncaught;
  const threw = code === 1 && !completed && uncaught !== undefined;
  const outcome = c.outcome;
  if (outcome === "guard") {
    const g = row?.guard;
    if (g === undefined) return fail("a guard program needs `guard` in its manifest row");
    if (!threw || uncaught !== g.uncaught) return fail(`expected ${JSON.stringify(g.uncaught)}, got ${JSON.stringify(uncaught ?? null)} (exit ${code})`);
    const prefix = expected.subarray(0, g.stdout);
    if (!prefix.equals(stdout)) return fail(stdoutDiff(prefix, stdout));
    return { pass: true, detail: "guard TypeError" };
  } else if (outcome.startsWith("trap:")) {
    const message = outcome.slice(5);
    if (code !== 2 || completed || !trap?.includes(message, "lith: trap:".length)) {
      return fail(`expected trap containing ${JSON.stringify(message)}, got ${trap ?? `exit ${code}`}`);
    }
  } else if (outcome === "uncaught") {
    if (!threw) return fail(`expected an uncaught exception, got exit ${code}`);
    if (!reportMatches) return fail(`expected ${JSON.stringify(row.uncaught)}, got ${JSON.stringify(uncaught ?? null)}`);
  } else if (!completed) {
    return fail(`expected completion${row?.exit ? ` with exit ${row.exit}` : ""}, got exit ${code}`);
  }
  if (!expected.equals(stdout)) return fail(stdoutDiff(expected, stdout));
  return { pass: true, detail: "" };
}

/** Why a finished run of `c` is wrong, or undefined. A program without an expected stdout must still end as its row says. */
export function runProblem(c, run) {
  const { pass, detail } = compareRun(c, existsSync(c.expectedFile) ? readFileSync(c.expectedFile) : run.stdout, run);
  return pass ? undefined : detail;
}

/** Expected / actual of the line with the first difference (each cut to 160 bytes). */
function stdoutDiff(expected, actual) {
  let i = 0;
  const n = Math.min(expected.length, actual.length);
  while (i < n && expected[i] === actual[i]) i++;
  const lineAt = (b) => {
    const start = i === 0 ? 0 : b.lastIndexOf(10, i - 1) + 1;
    if (start >= b.length) return "<eof>";
    const lf = b.indexOf(10, start);
    const end = lf < 0 ? b.length : lf + 1;
    return JSON.stringify(b.toString("utf8", start, Math.min(end, start + 160)));
  };
  return `stdout differs at byte ${i} (expected ${expected.length} bytes, got ${actual.length})\n- ${lineAt(expected)}\n+ ${lineAt(actual)}`;
}
