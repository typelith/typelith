// node packages/web/test/size.mjs <project dir> [source directories relative to the project]
import { readdirSync, readFileSync, existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { closeParser, eraseTypes, moduleReferences, parse } from "../../i18n/compiler/syntax.ts";
import { mayImportSerde } from "../src/vite.mjs";
import { createPlans } from "../src/plans.mjs";

if (!process.argv[2]) throw new Error("usage: size.mjs <project dir>");
const dir = realpathSync(process.argv[2]);
function* sources(base) {
  for (const d of readdirSync(base, { withFileTypes: true })) {
    if (d.name.startsWith(".") || ["node_modules", "dist", "build", "out", "target"].includes(d.name)) continue;
    const file = join(base, d.name);
    if (d.isDirectory()) yield* sources(file);
    else if (d.isFile() && /\.[cm]?tsx?$/.test(file) && !file.endsWith(".d.ts")) {
      const source = readFileSync(file, "utf8");
      if (source.includes("import")) yield [file, source];
    }
  }
}
function report(label, text) {
  console.log(label, "raw", Buffer.byteLength(text), "gzip", gzipSync(text).length, "bytes");
}
const entry = resolve(import.meta.dirname, "../src/modules/serde.ts");
async function interpreter() {
  let vite;
  try { vite = createRequire(join(dir, "package.json")).resolve("vite"); }
  catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
  if (vite) {
    const { build } = await import(pathToFileURL(vite).href);
    const result = await build({
      configFile: false, root: dir, logLevel: "error",
      plugins: [{ name: "measure-json", resolveId: id => id === "virtual:json" ? id : null,
        load: id => id === "virtual:json" ? 'export {json,__codec,__decode,__safeDecode,__encode} from ' + JSON.stringify(entry) : null }],
      build: { write: false, minify: true, rollupOptions: { input: "virtual:json", preserveEntrySignatures: "strict" } },
    });
    return [result].flat().flatMap(x => x.output).map(chunk => chunk.code ?? "").join("");
  }
  // A standalone Typelith checkout has no Vite. Count the whole unminified
  // import closure instead of reporting the interpreter without its dependencies.
  console.error("No project Vite. Interpreter includes all formats, type-erased, unminified.");
  const files = new Map();
  function visit(file) {
    if (files.has(file)) return;
    const { code, problem } = eraseTypes(file, readFileSync(file, "utf8"));
    if (problem) throw new Error(problem.message);
    files.set(file, code);
    const lease = parse(file, code);
    try {
      for (const { specifier } of moduleReferences(lease.sourceFile)) {
        const path = resolve(dirname(file), specifier);
        visit(existsSync(path) ? path : path.replace(/\.js$/, ".ts"));
      }
    } finally { lease.dispose(); }
  }
  visit(entry);
  return [...files.values()].join("\n");
}

const service = await createPlans();
try {
  const roots = [];
  for (const base of process.argv.length > 3 ? process.argv.slice(3) : ["."]) {
    for (const [file, code] of sources(resolve(dir, base))) if (await mayImportSerde(file, code)) roots.push([file, code]);
  }
  const plans = await Promise.all(roots.map(([file, code]) => service.get(file, code)));
  const data = plans.filter(p => p.sites.length).map(({ table, sites }) =>
    JSON.stringify(table) + sites.map(s => "[" + ["t", s.read, s.write, s.methods].join(",") + "]").join(",")).join("\n");
  const runtime = await interpreter();
  report("plans (" + plans.reduce((n, p) => n + p.sites.length, 0) + " calls)", data);
  report("interpreter", runtime);
  report("total", runtime + "\n" + data);
} finally {
  await service.close();
  closeParser();
}
