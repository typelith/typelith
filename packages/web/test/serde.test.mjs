import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { lith } from "@typelith/web/vite";
import { decodeMappings } from "../../i18n/compiler/edits.ts";
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";
import { LITH_TSCONFIG } from "../../compiler/test/support/front-end.mjs";

function project(t, tsconfig = "tsconfig.json") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "web-serde-")));
  const write = (name, source) => {
    const file = join(dir, name);
    writeFileSync(file, source);
    return file;
  };
  write("package.json", JSON.stringify({ name: "demo", type: "module", imports: { "#db/*": "./*.ts" } }));
  const config = write(tsconfig, JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { module: "NodeNext", noEmit: true, allowImportingTsExtensions: true } }));
  const plugin = lith(tsconfig === "tsconfig.json" ? {} : { tsconfig: config });
  t.after(async () => {
    await plugin.closeBundle();
    rmSync(dir, { recursive: true, force: true });
  });
  const transform = async code => plugin.transform(code, write("main.ts", code));
  return { dir, write, plugin, transform };
}

const error = (path, what, mark) => "true SerdeError " + [path, what, mark].join(" ") + " " + path + " expected " + what + " at " + mark;
const arm = k => error("$", "a value matching a union arm (" + k + ")", 0);
const expected = [
  '{"label":"根","children":[{"label":"子","children":[]}]}',
  '{"list":[true,"hi",null],"site":"https://example.org/","big":"12345678901234567890","bytes":"AQID","ids":[2,1],"flags":{"q":false},"when":"2026-03-04"}',
  "2 false 2 https://example.org/ 12345678901234567890",
  '5 {"op":"b","item_count":"4","tags":["x","y"],"extra":{"a":[1,null]}}',
  '{"op":"a","item_count":"5","tags":["x"]}',
  error("$", "object", 0), error("$.item_count", "string", 4),
  '6 7 1', '{"eventType":"a","itemCount":2,"tags":[]} 1',
  'firstName,missing true false {"first-name":"two"}',
  error("$.first-name", "string", 2),
  '{"FirstName":"a"}', '{"FIRST_NAME":"b"}', "c",
  '{"id":1,"z":2} {"id":1}', '{"b":4,"a":3}', '{"__proto__":{"a":1},"x":[false,null]}',
  "[1,2] []", "null right", "null", "1 2 3 4 5",
  error("$.z", "string", 1), error("$.a[0].n", "boolean", 5), error("$.a[1]", "number", 4),
  error("$", "tuple", 2), error("$", "tuple", 2), error("$.x", "known field", 2),
  error("$", "ok", 0), error("$", "string", 0), error("$", "URL", 0), error("$", "base64", 0),
  error("$", "bigint", 0), error("$.y", 'map key "x"', 2),
  error("$", "Expected property name or '}' in JSON at position 1 (line 1 column 2)", 0),
  error("$", "Unexpected non-whitespace character after JSON at position 2 (line 1 column 3)", 0),
  error("$", `Unexpected token ']', "[1,]" is not valid JSON`, 0),
  error("$", "Exponent part is missing a number in JSON at position 11 (line 2 column 4)", 0),
  error("$", "Bad Unicode escape in JSON at position 5 (line 1 column 6)", 0),
  error("$", "Unexpected end of JSON input", 0), error("$.x", "number", 4),
  error("$.itemCount", "non-conflicting extension key", 2),
  error("$", "valid UTF-8", 0), error("$.a", "invalid", 2),
  error("$.item_count", "non-conflicting extension key", 0), error("$", "wire value", 0),
  ...["literal", "object discriminant"].map(arm),
  'true {"a":-2147483648,"b":4294967295,"c":0.10000000149011612,"d":"-9","e":"18446744073709551615","n":1.5,"big":"7"}',
  '{"a":-2147483648,"b":4294967295,"c":0.10000000149011612,"d":"-9","e":"18446744073709551615","n":1.5,"big":"7"} 3',
  error("$.a", "a whole number of 32 bits", 2), error("$.a", "a whole number of 32 bits", 2),
  error("$.b", "a whole number of 32 bits without a sign", 2), error("$.c", "a number in the range of f32", 2),
  error("$.d", "a whole number of 64 bits", 2), error("$.e", "a whole number of 64 bits without a sign", 2), error("$.e", "bigint", 2),
  "[1,null] null 5", error("$", "a whole number of 64 bits without a sign", 0),
  error("$", "a value that does not contain itself", 0), '{"x":[1],"y":[1],"list":[null,"2"]}',
  "",
].join("\n");

test("one transcript in a native program and in Node after the Vite transform", async t => {
  const { dir, plugin, transform } = project(t, "lith.json");
  const file = join(import.meta.dirname, "serde-cases.ts");
  const source = readFileSync(file, "utf8");
  const output = await transform(source);
  assert.deepEqual(output.map.sourcesContent, [source]);
  assert.equal(output.code.match(/const __lith=/g).length, 1);
  const runtime = pathToFileURL(plugin.resolveId("lith:serde")).href;
  const run = code => execFileSync(process.execPath, ["--import", resolve(import.meta.dirname, "../../host-node/src/ts-loader.mjs"),
    "--input-type=module-typescript", "-"], {
    input: code.replaceAll('"lith:serde"', JSON.stringify(runtime)), encoding: "utf8", cwd: dir,
  });
  const browser = run(output.code);
  assert.equal(browser, expected);
  const bin = join(dir, "cases");
  buildProgram([file, "--dev", "--jobs", "2", "-o", bin]);
  const native = runProgram(bin);
  assert.equal(native, expected);
  assert.equal(browser, native);
  // A native program refuses these values at the cast. In a browser the writer is the one that looks.
  const wrong = `import { encode, json, SerdeError } from "lith:serde";
${source.slice(source.indexOf("function show("), source.indexOf("function bad("))}
${source.slice(source.indexOf("function rejected("), source.indexOf("interface Tree"))}
rejected(() => encode<number | string>(json, true as unknown as number | string));
rejected(() => encode<string[] | number[]>(json, [false] as unknown as string[] | number[]));`;
  assert.equal(run((await transform(wrong)).code), [arm("type tag"), arm("array element"), ""].join("\n"));
});

test("a Vite DOM project can override lib for serde without losing Temporal factory names", async t => {
  const { write, transform } = project(t, "lith.json");
  write("tsconfig.app.json", JSON.stringify({
    extends: LITH_TSCONFIG, compilerOptions: { module: "NodeNext", lib: ["ESNext", "DOM"] },
  }));
  write("lith.json", JSON.stringify({
    extends: "./tsconfig.app.json", compilerOptions: { lib: ["ESNext", "lith.web", "lith"] },
  }));
  write("row.ts", `export interface Row {
    url: URL; bytes: Uint8Array; ids: Set<number>; flags: Map<string, boolean>; when: Temporal.PlainDate;
  }`);
  const header = 'import { codec, json } from "lith:serde";\n';
  const out = await transform(header + 'import type { Row } from "#db/row"; export const c = codec<Row>(json);');
  assert.match(out.code, /"Temporal\.PlainDate"/);
  await assert.rejects(transform(header + "class PlainDate {} codec<PlainDate>(json);"),
    /TSS0016: serde: target type cannot be represented by JSON/);
});

test("barrel alias, recursive #db import, UTF-8 positions and type-only hot updates", async t => {
  const { dir, plugin, transform, write } = project(t);
  write("api.ts", 'export { codec as make, json } from "lith:serde";');
  const type = "export interface Row { title: string; children: Row[] }";
  const file = write("row.ts", type);
  const code = 'import { make, json } from "./api.js";\nimport type { Row } from "#db/row";\n' +
    '/* 中文😀 */ export const c = make<Row>(json, { unknownFields: "ignore" });';
  const watched = new Set(), invalidated = [], mod = { id: join(dir, "main.ts") };
  const server = {
    watcher: { add(paths) { for (const p of paths) watched.add(p); } },
    moduleGraph: {
      getModulesByFile(path) { return path === mod.id ? new Set([mod]) : undefined; },
      invalidateModule(m) { invalidated.push(m); },
    },
  };
  plugin.configureServer(server);
  const first = await transform(code);
  assert.match(first.code, /"title"/);
  assert.match(first.code, /中文😀 .*__lithcodec\(\[__lith,/);
  const lines = first.code.split("\n");
  const generated = lines.findIndex(line => line.includes("__lithcodec("));
  const original = code.split("\n")[2];
  const segments = decodeMappings(first.map.mappings)[generated];
  for (const [replacement, token] of [["__lithcodec(", "make<"], ["json,", "json,"]]) {
    const column = lines[generated].indexOf(replacement);
    assert.deepEqual(segments.find(seg => seg[0] === column), [column, 0, 2, original.indexOf(token)]);
  }
  assert.ok(watched.has(file));
  const update = text => {
    write("row.ts", text);
    return plugin.handleHotUpdate({ file, server, modules: [] });
  };
  assert.equal(await update(type + "\n// no new fields"), undefined);
  assert.deepEqual(invalidated, []);
  assert.deepEqual(await update(type.replace("title", "label")), [mod]);
  assert.deepEqual(invalidated, [mod]);
  const second = await transform(code);
  assert.match(second.code, /"label"/);
  assert.doesNotMatch(second.code, /"title"/);
});

test("Vite re-transforms a cached module only when its imported plan changes", async t => {
  const vite = await import("vite");
  const { dir, plugin, write } = project(t);
  const source = 'export interface Row { oldName: string }';
  const file = write("row.ts", source);
  write("main.ts", 'import { codec, json } from "lith:serde"; import type { Row } from "#db/row"; export const c = codec<Row>(json);');
  const server = await vite.createServer({
    root: dir, configFile: false, plugins: [plugin],
    server: { middlewareMode: true, watch: null, fs: { allow: [dir, resolve(import.meta.dirname, "../..")] } },
  });
  try {
    const transform = () => server.transformRequest("/main.ts");
    const update = text => {
      write("row.ts", text);
      return plugin.handleHotUpdate({ file, server, modules: [] });
    };
    const first = await transform();
    assert.match(first.code, /oldName/);
    assert.equal(await update(source + "\n// comment"), undefined);
    assert.equal((await transform()).code, first.code);
    const changed = await update(source.replace("oldName", "newName"));
    assert.ok(changed.some(mod => mod.url === "/main.ts"));
    const next = await transform();
    assert.match(next.code, /newName/);
    assert.doesNotMatch(next.code, /oldName/);
  } finally { await server.close(); }
});

test("planner and escaped-function diagnostics point to the source, and recover", async t => {
  const { transform } = project(t);
  const header = 'import { codec, json, decode } from "lith:serde";\n';
  await assert.rejects(transform(header + '  codec<Map<number, string>>(json);'), /main\.ts:2:3: .*serde: Map key type must be string/);
  await assert.rejects(transform(header + 'const f = codec;'), /main\.ts:2:11: .*codec requires a static type/);
  await assert.rejects(transform(header + 'function get<T>() { return decode<T>(json, "1"); }'), /main\.ts:2:\d+: .*serde: target type cannot be represented by JSON/);
  assert.match((await transform(header + 'codec<number>(json);')).code, /__lithcodec/);
});

test("keychain and picker browser import closures link through the plugin", () => {
  // Let Node resolve the actual package exports/imports under the browser
  // condition. Link the transformed closure without running any host methods.
  const child = `
    import { SourceTextModule } from "node:vm";
    import { pathToFileURL, fileURLToPath } from "node:url";
    import { readFileSync } from "node:fs";
    import { lith } from "@typelith/web/vite";
    import { eraseTypes } from "../../i18n/compiler/syntax.ts";
    const plugin = lith(), modules = new Map();
    async function load(url) {
      const file = fileURLToPath(url);
      const source = readFileSync(file, "utf8");
      const result = await plugin.transform(source, file);
      const js = eraseTypes(file, result?.code ?? source);
      if (js.problem) throw new Error(file + " " + js.problem.message);
      return new SourceTextModule(js.code, { identifier: url });
    }
    function link(id, parent) {
      const target = plugin.resolveId(id);
      if (id.startsWith("lith:") && !target) throw new Error("unresolved " + id);
      const url = target ? pathToFileURL(target).href : import.meta.resolve(id, parent.identifier);
      if (!modules.has(url)) modules.set(url, load(url));
      return modules.get(url);
    }
    try {
      const root = new SourceTextModule('import "../../keychain/src/index.ts"; import "../../picker/src/index.ts";',
        { identifier: pathToFileURL(process.cwd() + "/entry.mjs").href });
      await root.link(link);
      for (const host of ["keychain/src/host/unsupported.ts", "picker/src/host/web.ts"]) {
        if (![...modules.keys()].some(url => url.endsWith("/" + host))) throw new Error("not linked: " + host);
      }
    } finally { await plugin.closeBundle(); }
  `;
  execFileSync(process.execPath, ["--conditions=browser", "--experimental-vm-modules", "--experimental-import-meta-resolve",
    "--input-type=module", "-e", child], { cwd: import.meta.dirname });
});
