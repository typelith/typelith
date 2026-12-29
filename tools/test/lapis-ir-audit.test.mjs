// tools/lapis/lapis-ir-audit.mjs reader and counters on a hand-written .ll program (fixtures/lapis-ir-audit): unit identity
// cross-checks, property-table classification through sym.prop, DefKey callee resolution, tuple guards, alloc.stack,
// target statuses (PENDING / FAIL / REGRESSED / NOT-AVAILABLE) and the escape-report contract.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { audit, evaluate, normalizeAuditArgv, serializeReport, summariseEscape } from "../lapis/lapis-ir-audit.mjs";
import { decodeLlName, labelBase, parseUnit, resolveProgram } from "../lapis/ir-audit-parse.mjs";

const fixtures = fileURLToPath(new URL("./fixtures/lapis-ir-audit", import.meta.url));
const SHARED = "@lapisui/primitives:src/components/shared.ts";

test("llStr names and label bases decode", () => {
  assert.equal(decodeLlName('"a\\22b\\C3\\A9"'), 'a"bé');
  assert.equal(decodeLlName("plain"), "plain");
  assert.equal(labelBase("tuple.fail.248"), "tuple.fail");
  assert.equal(labelBase("bb7"), "bb7");
});

test("per-function and per-unit counts", () => {
  const r = audit(fixtures);
  assert.equal(r.source.units, 6);
  assert.equal(r.source.moduleUnits, 2);
  assert.equal(r.source.supportUnits, 4);
  const part = r.functions[`${SHARED}#part`];
  assert.deepEqual({ ...part }, {
    clones: 1, lines: 34, pget: 2, pset: 1, phas: 1, cdp: 1, strEq: 1, strictEq: 3, slotNew: 1, gcAlloc: 1, cgCall: 1,
    tupleChains: 1, tupleChecks: 2, elementView: 2, allocas: 1, stackObjects: 1,
  });
  assert.equal(r.functions[`${SHARED}#mergeStyle`].pget, 1);
  assert.equal(r.functions[`${SHARED}#ariaProps`], undefined);
  const shared = r.units.find(u => u.module === SHARED);
  assert.equal(shared.lines, readFileSync(join(fixtures, "mod_aad42e45d52fd285.ll"), "utf8").split("\n").length - 1);
  assert.equal(shared.pget, 3);
  assert.equal(r.groups["@lapisui/primitives"].pget, 3);
  assert.equal(r.groups["lapis-related"].pget, 3, "std and support units are outside the Lapis scope");
  assert.equal(r.elementView.tyid, 7);
  assert.equal(r.elementView.sites, 2);
  assert.deepEqual(r.calls.effects, { attrEffect: { defined: false, sites: 0 }, styleEffect: { defined: false, sites: 0 } });
  assert.equal(r.calls.applyPredicatesPresent, false);
});

test("unit identity disagreements are errors, not guesses", () => {
  const text = readFileSync(join(fixtures, "mod_aad42e45d52fd285.ll"), "utf8");
  const wrongFile = parseUnit("mod_aad42e45d52fd285.ll", text.replace('directory: "@lapisui/primitives"', 'directory: "lapis"'));
  assert.throws(() => resolveProgram([wrongFile]), /DIFile .* disagrees/);
  // A unit whose name is not sym.moduleUnit(source_filename) but carries subprograms is not silently a support unit.
  const renamed = parseUnit("mod_0000000000000000.ll", text);
  assert.throws(() => resolveProgram([renamed]), /not sym.moduleUnit/);
});

test("property-table entries that do not match sym.prop stop the audit", () => {
  const dir = mkdtempSync(join(tmpdir(), "ir-audit-"));
  try {
    cpSync(fixtures, dir, { recursive: true });
    const p = join(dir, "prog_props_get.ll");
    writeFileSync(p, readFileSync(p, "utf8").replace('c"foo"', 'c"bar"'));
    assert.throws(() => audit(dir), /not matching sym.prop/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("targets: pending, enforced, regressed and not-available are explicit", () => {
  const r = audit(fixtures);
  const rows = evaluate(r, undefined, undefined);
  const by = id => rows.find(x => x.id === id);
  assert.equal(by("shared-helpers").status, "PENDING");
  assert.equal(by("shared-helpers").value, 34 + 2);
  assert.equal(by("apply-predicates-scan").status, "MET");
  assert.equal(by("escape-props-heap").status, "NOT-AVAILABLE");
  assert.equal(by("effects-per-element").status, "NOT-MEASURABLE");
  const enforced = evaluate(r, undefined, new Set(["shared-helpers", "escape-props-heap"]));
  assert.equal(enforced.find(x => x.id === "shared-helpers").status, "FAIL");
  assert.equal(enforced.find(x => x.id === "escape-props-heap").status, "FAIL", "an enforced target that cannot be measured fails");
  assert.ok(evaluate(r, undefined, "all").every(x => x.status === "MET" || x.status === "FAIL"));
  const baseline = { targets: [{ id: "components-pget", value: 2 }] };
  assert.equal(evaluate(r, baseline, undefined).find(x => x.id === "components-pget").status, "REGRESSED");
});

test("escape report contract", () => {
  const arg = { callee: "@lapisui/kit:src/button.ts#Button", param: 0 };
  const site = (o) => ({ module: "lapis-ui-gallery:main.ts", function: "App", line: 1, column: 1, kind: "object-literal", fate: "heap", argument: arg, emitted: true, ...o });
  const report = { schema: "lith.escape-report.v1", sites: [
    site({ reason: "escapes", via: "dynamic-call" }), site({ reason: "escapes", via: "callee-param", callee: arg.callee, param: 0 }),
    site({ fate: "sroa", reason: null }), site({ reason: "cap-exceeded", cap: "SHAPE_SPEC_CAP", limit: 8, need: 9 }),
    site({ kind: "object-rest", reason: "materialized-rest", argument: undefined }),
    site({ reason: "escapes", via: "return", argument: undefined }),          // not a call argument: not component props
    site({ reason: "escapes", via: "return", emitted: false }),               // not emitted: not counted
  ] };
  const s = summariseEscape({ schemaVersion: 1, command: "inspect", status: 0, result: report });
  assert.equal(s.sites, 6);
  assert.equal(s.disallowedPropsHeap, 1, "callee-param is not an allowed reason");
  assert.equal(s.allowedPropsHeapIn.gallery, 2, "dynamic-component + shape-cap");
  assert.equal(s.byKindFate["component-props"].sroa, 1);
  assert.equal(s.byKindFate["object-literal"].heap, 4);
  assert.equal(s.heapReasons["materialized-rest"], 1);
  assert.equal(s.heapVia["escapes via return"], 1);
  assert.deepEqual(s.propsHeap, { "dynamic-component": 1, "escapes via callee-param": 1, "shape-cap": 1 });
  assert.throws(() => summariseEscape({ schema: "other", sites: [] }), /schema/);
  assert.throws(() => summariseEscape({ ...report, sites: [site({ reason: null })] }), /reason/);
  assert.throws(() => summariseEscape({ ...report, sites: [site({ reason: "because" })] }), /unknown reason/);
  assert.throws(() => summariseEscape({ ...report, sites: [site({ kind: "component-props", reason: "escapes" })] }), /bad kind/);
  const r = audit(fixtures, { escape: s });
  assert.equal(evaluate(r, undefined, undefined).find(x => x.id === "escape-props-heap").status, "PENDING");
});

test("checked-in audit is canonical and detects a one-call regression after serialization", () => {
  const text = readFileSync(new URL("../lapis/ir-audit-baseline.json", import.meta.url), "utf8");
  const before = JSON.parse(text);
  assert.equal(serializeReport(before), text);
  const after = structuredClone(before);
  after.groups["@lapisui/kit"].pget++;
  const roundTrip = JSON.parse(serializeReport(after));
  assert.deepEqual(roundTrip, after);
  assert.equal(evaluate(roundTrip, before).find(t => t.id === "components-pget").status, "REGRESSED");
  assert.deepEqual(normalizeAuditArgv(["--escape", "--check", "--baseline", "b.json"]), ["--escape=auto", "--check", "--baseline", "b.json"]);
  assert.deepEqual(normalizeAuditArgv(["--escape", "e.json", "--check"]), ["--escape", "e.json", "--check"]);
});
