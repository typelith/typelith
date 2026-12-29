// Keep project identity across versions, but never across reduction trials.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { launch, options } from "../dfz/launch.mjs";
import { nativeLith } from "../lib/native-lith.mjs";

// Require both the executor observation and a successful revision before editing again.
async function hot(dir, versions, expected, threads, changeLayout) {
  const source = join(dir, "value.ts");
  const entry = join(dir, "watch.ts");
  const edit = i => writeFileSync(source, versions[i]["value.ts"]);
  edit(0);
  writeFileSync(entry, `import { value } from "./value.js";
let previous = -1;
setInterval(() => {
  const n = value();
  if (n !== previous) { console.error("observed=" + n); previous = n; }
}, 5);`);
  writeFileSync(join(dir, "package.json"), '{"name":"mutate-hot","type":"module"}');
  const child = spawn(nativeLith(), ["watch", "--run", entry, "--jobs", String(threads),
    "--no-line-tables", "--cache-dir", join(dir, "cache")], { cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
  const lines = createInterface({ input: child.stderr });
  let i = 0, ack = false, seen = false, log = "";
  let timer = setTimeout(() => lines.close(), 120000);
  try {
    for await (const line of lines) {
      log += line + "\n";
      const restart = changeLayout && i === 2;
      if (line === "[hot-ready]") {
        if (i && !restart) break;
        if (!i) ack = true;
      } else if (line.startsWith("[hot-revision] ")) {
        const event = JSON.parse(line.slice(15));
        if (event.decision !== (restart ? "restart" : "apply") ||
            event.code !== (restart ? "inheritance" : "HOT_APPLIED") || !event.files.includes(source)) break;
        ack = true;
      } else if (line.startsWith("observed=")) {
        if (!expected[i].equals(Buffer.from(line.slice(9) + "\n"))) break;
        seen = true;
      } else if (line.includes("[hot-rollback]") || (!restart && line.includes("[hot-restart]"))) break;
      if (!seen || !ack) continue;
      if (++i === versions.length) return;
      seen = ack = false;
      edit(i);
      clearTimeout(timer);
      timer = setTimeout(() => lines.close(), 30000);
    }
    return { kind: "hot", phase: "v" + i, detail: log || "watch timed out", expected };
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) {
      const done = once(child, "close");
      child.kill("SIGTERM");
      await done;
    }
  }
}

export function mutate(seed, mode) {
  const base = readFileSync(new URL("../../tests/trace/own/closure-basic.ts", import.meta.url), "utf8");
  const counter = "return (x) => x + n;";
  if (!base.includes(counter) || !base.includes("const base = 10;")) throw Error("closure-basic mutation sites changed");
  const changeLayout = seed % 2 === 1;
  const sequence = [0, 1, 2].map(i => {
    const n = seed + i + 1;
    if (mode === "hot-reload") return {
      "main.ts": 'import { value } from "./value.js";\nconsole.log(value());',
      "value.ts": changeLayout && i === 2
        ? `class Base { n = ${n}; }\nclass Child extends Base {}\nexport function value(): number { return new Child().n + ${seed}; }`
        : `export function value(): number { return ${n} + ${seed}; }`,
    };
    const prefix = `import { delta, Derived } from "./base.js";
console.log(new Derived().read());\n`;
    return {
      "base.ts": `export const delta = ${n};
class Base {
  ${["", "extra = 1;", 'extra = "ref";'][i]}
  read(): number { return delta; }
}
export class Derived extends Base {
  tail = ${n + 1};
  ${i === 2 ? "override read(): number { return this.tail; }" : ""}
}`,
      "main.ts": prefix + base.replace("const base = 10;", "const base = delta;")
        .replace(counter, i ? "const bias = base; return (x) => x + n + bias;" : counter),
    };
  });
  return { sequence, cache: true, modes: ["dev", "dev-cold", "release", "release-cold"],
    node: files => ({ ...files, "main.ts": files["main.ts"].replace('.js"', '.ts"') }),
    hot: mode === "hot-reload" ? (...args) => hot(...args, changeLayout) : undefined };
}

if (import.meta.main) {
  const opts = options({ mode: { type: "string", default: "cache" } });
  if (!["cache", "hot-reload"].includes(opts.mode)) throw Error("expected --mode cache or hot-reload");
  await launch(opts, seed => mutate(seed, opts.mode));
}
