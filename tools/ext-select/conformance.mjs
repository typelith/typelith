import { mkdirSync, readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import * as ts from "../lib/typescript.mjs";
import { root, out } from "./sources.mjs";
import { staticReason } from "./test262.mjs";

export function splitFiles(id, text) {
  const parts = text.split(/^\s*\/\/\s*@filename:\s*([^\r\n]+)\r?$/gim);
  if (parts.length === 1) return new Map([[id.split("/").pop(), text]]);
  if (parts[0].replace(/^\s*\/\/.*$/gm, "").trim()) return "code before @filename";
  const files = new Map();
  for (let i = 1; i < parts.length; i += 2) {
    const name = parts[i].trim().replace(/^\//, "");
    if (!/^[\w./-]+\.ts$/.test(name) || /(^|\/)\.{1,2}\//.test(name) || name.startsWith("/") ||
        name.endsWith(".d.ts") || files.has(name)) return "virtual filesystem:" + name;
    files.set(name, parts[i + 1]);
  }
  return files;
}

function inspect(name, text) {
  const tree = ts.parse(name, text);
  function visit(n) {
    if (ts.isCallExpression(n) && n.expression.getText(tree) === "Atomics.wait") return "blocking Atomics.wait";
    if (ts.isPropertyAssignment(n) && n.name.getText(tree) === "done" && n.initializer.kind === ts.SyntaxKind.FalseKeyword)
      return "iterator without termination guarantee";
    if (n.kind === ts.SyntaxKind.DeclareKeyword) return "ambient dependencies";
    if (n.kind === ts.SyntaxKind.AnyKeyword) return "explicit any";
    if (ts.isIdentifier(n) && /^(process|require|fetch|setInterval|setTimeout|window|document)$/.test(n.text))
      return "host dependency:" + n.text;
    if (n.kind === ts.SyntaxKind.ImportKeyword || ts.isImportEqualsDeclaration(n)) return "dynamic or CommonJS";
    if (ts.isStringLiteral(n) && n === n.parent.moduleSpecifier && !n.text.startsWith(".")) return "external module";
    if (ts.isWhileStatement(n) || ts.isDoStatement(n) || (ts.isForStatement(n) && !n.condition)) return "unbounded loop";
    return n.forEachChild(visit);
  }
  return staticReason(tree) || visit(tree);
}

export function conformance(dir) {
  const selected = new Map(), excluded = {}, owners = new Map();
  const tmp = mkdtempSync(join(out, "strict-"));
  try {
    for (const id of readdirSync(dir, { recursive: true }).sort()) {
      if (!/\.tsx?$/.test(id)) continue;
      if (!/^(controlFlow|types|classes|async|expressions|es202\d|enums|constEnums|functions|interfaces|es6|statements)\//.test(id)) {
        excluded[id] = "outside strict slice"; continue;
      }
      const text = readFileSync(join(dir, id), "utf8");
      const files = splitFiles(id, text);
      if (typeof files === "string") { excluded[id] = files; continue; }
      for (const [name, body] of files) {
        const reason = !name.endsWith(".ts") ? "JSX" : inspect(name, body);
        if (reason) { excluded[id] = reason; break; }
      }
      if (excluded[id]) continue;
      for (const [name, body] of files) {
        const path = join(tmp, String(selected.size), name);
        owners.set(path, id);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, body);
      }
      selected.set(id, Object.fromEntries(files));
    }
    writeFileSync(join(tmp, "tsconfig.json"), JSON.stringify({
      extends: join(root, "packages/tsconfig/tsconfig.json"),
      compilerOptions: { types: [], target: "esnext", module: "esnext", moduleResolution: "bundler",
        moduleDetection: "force", allowImportingTsExtensions: true, noEmit: true },
    }));
    // tsc stops after syntax diagnostics. Remove whole rejected projects
    // and repeat until the remaining set really passes semantic checking.
    while (selected.size) {
      const before = selected.size;
      const r = spawnSync(process.execPath, [join(root, "node_modules/typescript7/bin/tsc"), "-p", ".", "--pretty", "false"],
        { cwd: tmp, encoding: "utf8", maxBuffer: 64 << 20 });
      if (r.error || r.signal || ![0, 1, 2].includes(r.status) || r.stderr) throw r.error ?? Error(r.stderr || r.signal);
      for (const line of r.stdout.split(/\r?\n/)) {
        if (!line || /^\s/.test(line)) continue;
        const match = /^(.+)\(\d+,\d+\): error TS(\d+):/.exec(line);
        const owner = match && owners.get(join(tmp, match[1]));
        if (!owner) throw Error(line);
        excluded[owner] ??= "strict TS" + match[2];
        selected.delete(owner);
      }
      if (!r.status) break;
      if (before === selected.size) throw Error("no localized diagnostics");
      for (const [path, id] of owners) if (!selected.has(id)) {
        rmSync(path);
        owners.delete(path);
      }
    }
    return { selected, excluded };
  } finally { rmSync(tmp, { recursive: true }); }
}
