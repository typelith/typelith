import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ast, each, parse } from "@typelith/i18n/compiler/syntax";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { RemoteChecker } from "@typelith/compiler/checker-node";
import {
  createFrontendSession, InMemoryFrontendCacheStore, InlineSerialWorkerPool,
  NoopMacroRunner, resolveRawDiag,
} from "@typelith/compiler/fe";
import { generatedStdHint } from "@typelith/compiler/driver/project/check-std-artifacts";
import { exportSerde } from "@typelith/compiler/fe/passes/t2/serde/serde-export";

const stdRoot = fileURLToPath(new URL("../../std", import.meta.url));
function nearest(dir) {
  for (;;) {
    const path = join(dir, "tsconfig.json");
    if (existsSync(path)) return path;
    if (dir === dirname(dir)) return;
    dir = dirname(dir);
  }
}
/** The `lith` whose checker answers: that of the installed toolchain, else the one built in this checkout. */
async function lithBinary() {
  const home = process.env.LITH_HOME;
  if (home) return join(home, "bin", process.platform === "win32" ? "lith.exe" : "lith");
  return (await import("../../../tools/lib/native-lith.mjs")).nativeLith({ checkerOnly: true });
}
class BrowserClient extends RemoteChecker {
  async projectConfig(request) {
    const config = await super.projectConfig(request);
    const conditions = [...new Set([...config.conditions, "browser"])];
    return { ...config, conditions, options: config.options && { ...config.options, customConditions: conditions } };
  }
}

// Attach syntax ranges only. TIR decides which of these calls actually target serde.
function ranges(file, source) {
  const lease = parse(file, source), calls = new Map();
  let prev = 0, bytes = 0;
  function visit(node) {
    if (ast.isCallExpression(node) && node.arguments.length) {
      const start = node.getStart(lease.sourceFile);
      bytes += Buffer.byteLength(source.slice(prev, start));
      prev = start;
      // codec<T>(...).decode(...) has two calls with the same start. The innermost wins.
      calls.set(bytes, { start, end: node.end, args: node.arguments[0].getStart(lease.sourceFile) });
    }
    each(node, visit);
  }
  try { visit(lease.sourceFile); } finally { lease.dispose(); }
  return pos => {
    const span = calls.get(pos);
    if (!span) throw new Error(file + ": cannot locate serde call at byte " + pos);
    return span;
  };
}

function diagnose(errors) {
  if (errors.length) throw new Error(errors.map(d =>
    d.file + ":" + d.line + ":" + d.col + ": error " + d.code + ": " + d.message).join("\n"));
}

export async function createPlans(tsconfig) {
  const binary = await lithBinary();
  const projects = new Map();
  let client, queue = Promise.resolve();
  function serial(fn) {
    const done = queue.then(fn);
    queue = done.catch(() => {});
    return done;
  }
  function project(file) {
    const tsconfigPath = tsconfig ? resolve(tsconfig) : nearest(dirname(file));
    const root = tsconfigPath ? dirname(tsconfigPath) : dirname(file);
    const key = tsconfigPath ?? root;
    if (!projects.has(key)) {
      const fs = createNodeReadonlyFs();
      const hint = generatedStdHint(fs, stdRoot);
      if (hint) throw new Error(hint);
      client ??= new BrowserClient(binary, process.cwd());
      const session = createFrontendSession({ tsconfigPath, stdRoot, projectRoot: root, entryFiles: [] }, {
        fs, checker: client, cache: new InMemoryFrontendCacheStore(),
        workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner(),
      }, { stdClosure: true });
      projects.set(key, { session, roots: new Set(), results: new Map(), watched: new Set() });
    }
    return projects.get(key);
  }
  async function refresh(p, changes) {
    p.dirty = true;
    const out = await p.session.inspectTir([...p.roots].sort(), changes);
    if (!out.ok) {
      for (const path of out.dependencies.watchedFiles) p.watched.add(path);
      diagnose(out.diagnostics);
    }
    const next = new Map(), changed = [], errors = [];
    p.watched = out.watchedFiles;
    for (const { filePath: file, moduleKey, origBytes, origLineStarts } of out.entries) {
      const source = new TextDecoder().decode(origBytes), raw = [];
      const prior = p.results.get(file);
      const range = prior?.source === source ? prior.range : ranges(file, source);
      const plan = exportSerde(file, out.index.segments.get(moduleKey), out.index, out.stdBind, range, raw);
      errors.push(...raw.map(d => resolveRawDiag(d, origLineStarts, origBytes)));
      const signature = JSON.stringify(plan);
      if (prior && prior.signature !== signature) changed.push(file);
      next.set(file, { source, range, plan, signature });
    }
    diagnose(errors);
    p.dirty = false;
    p.results = next;
    return changed;
  }
  return {
    async get(path, code, watch) {
      const file = realpathSync(path), p = project(file);
      p.roots.add(file);
      return serial(async () => {
        const source = code.replace(/^\uFEFF/, "");
        try {
          if (p.dirty || p.results.get(file)?.source !== source) await refresh(p, [{ path: file, kind: "update" }]);
        } finally { watch?.([...p.watched]); }
        const result = p.results.get(file);
        if (result.source !== source) throw new Error(file + ": run lith() before other source transforms");
        return result.plan;
      });
    },
    change(path, watch) {
      return serial(async () => {
        const changed = [];
        const exists = existsSync(path), file = exists ? realpathSync(path) : path;
        for (const p of projects.values()) {
          if (!p.watched.has(file) && !p.roots.has(file)) continue;
          if (!exists) p.roots.delete(file);
          changed.push(...await refresh(p, [{ path: file, kind: exists ? "update" : "delete" }]));
          watch?.([...p.watched]);
        }
        return changed;
      });
    },
    async close() {
      await queue;
      projects.clear();
      await client?.close();
      client = undefined;
    },
  };
}
