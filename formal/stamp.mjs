// Two seals. Each generated file carries a stamp over its own Lean import closure and body, so a proof change
// restamps only the files its module can reach. audit.digest covers every Lean source and the audit's own inputs.
import { consumers, checkConsumers } from './consumers.mjs';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
// Both only catch accidental edits (anyone can re-seal by hand). `lake exe lith-formal-gen --check` regenerates and
// compares, and Audit.lean checks the theorems. Those are the defence. The body comes on stdin (a 50 KB argv nears E2BIG).
const load = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const sources = dir => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })
  .flatMap(e => e.isDirectory() ? sources(dir + e.name + '/') : e.name.endsWith('.lean') ? [dir + e.name] : []);
const modules = sources('LithFormal/').sort();
const compiler = '../packages/compiler/src/';
const abi = '../crates/lith-abi/src/abi.gen.rs';
const kernel = '../crates/lith-runtime/src/gc/gc_kernel.gen.rs';
// What every output depends on besides its own modules: the toolchain, the driver (Gen.lean) and this file.
const generator = ['lakefile.toml', 'lean-toolchain', 'stamp.mjs', 'LithFormal/Gen.lean'];

/** The modules that register items of `output` (a path relative to formal/). */
function roots(output, read) {
  if (output === abi || output === compiler + 'emit/ir/m5-abi.gen.ts') return ['LithFormal/EmitAbi.lean'];
  if (output === kernel) return modules.filter(m => /^rs_(?:def|struct|enum)\s/m.test(read(m)));
  const option = 'set_option lith.tsFile ' + JSON.stringify(output.slice(compiler.length));
  return modules.filter(m => read(m).split('\n').some(line => line.startsWith(option)));
}
/** Every file whose text enters the stamp of `output`: the generator and the import closure of its roots. */
export function stampInputs(output, read = load) {
  const todo = roots(output, read);
  if (todo.length === 0) throw Error('No Lean module generates ' + output);
  const seen = new Set();
  while (todo.length > 0) {
    const path = todo.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    for (const [, name] of read(path).matchAll(/^import\s+(LithFormal(?:\.\w+)*)\s*$/gm)) todo.push(name.replaceAll('.', '/') + '.lean');
  }
  return [...new Set([...generator, ...seen])].sort();
}
function digest(paths, read) {
  const hash = createHash('sha256');
  for (const path of paths) hash.update(path).update('\0').update(read(path)).update('\0');
  return hash;
}
export const stamp = (output, body, read = load) =>
  '// lith-formal sha256 ' + digest(stampInputs(output, read), read).update(body).digest('hex');
export const auditInputs = ['Audit.lean', 'LithFormal.lean', 'audit.required', 'consumers.mjs',
  'gc-consumers.mjs', 'lakefile.toml', 'lean-toolchain', 'stamp.mjs', ...modules].sort();
export const auditDigest = (read = load) => digest(auditInputs, read).digest('hex') + '\n';

// GC-0 has no runtime exports. Gen checks the exact set against the Lean registry.
// Light checks reject missing output as soon as Engine-Gc declares a function.
const hasKernel = modules.some(p => p.startsWith('LithFormal/EngineGc/') && /^\s*rs_def\s/m.test(load(p)));
export const outputs = [abi, ...(hasKernel ? [kernel] : []), ...Object.keys(consumers).map(f => compiler + f)].sort();
function inventory(paths) {
  if (JSON.stringify(paths.sort()) !== JSON.stringify(outputs))
    throw Error('Generated inventory mismatch: expected ' + outputs + ', got ' + paths);
}
// Other generators own the files that name them in the first line. Anything else called .gen. has to come from Lean.
const otherGenerator = /^\/\/ (?:AUTO-GENERATED from tools\/wire\/|Written by lith-abi\/build\.rs)/;
async function check() {
  const generated = (dir, suffix) => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? generated(dir + e.name + '/', suffix) : e.name.endsWith(suffix) && !otherGenerator.test(load(dir + e.name)) ? [dir + e.name] : []);
  inventory([...generated('../crates/', '.gen.rs'), ...generated(compiler, '.gen.ts')]);
  if (process.argv[2] === '--inventory') return inventory(process.argv.slice(3));
  for (const path of outputs) {
    const text = load(path), newline = text.indexOf('\n');
    if (path === kernel && !text.slice(newline + 1).startsWith('#![forbid(unsafe_code)]\n'))
      throw Error('Missing safe Rust boundary in ' + path);
    if (text.slice(0, newline) !== stamp(path, text.slice(newline + 1))) throw Error('Stale ' + path);
  }
  if (load('audit.digest') !== auditDigest())
    throw Error('Stale audit.digest: run Audit.lean, review its result, then node stamp.mjs --seal-audit');
  await checkConsumers();
}
if (import.meta.main) {
  const [mode, output] = process.argv.slice(2);
  if (mode === '--check' || mode === '--inventory') await check();
  else if (mode === '--seal-audit') writeFileSync(new URL('audit.digest', import.meta.url), auditDigest());
  else if (mode === '--stamp' && outputs.includes(output)) process.stdout.write(stamp(output, readFileSync(0, 'utf8')) + '\n');
  else throw Error('usage: stamp.mjs --check | --seal-audit | --stamp <output> | --inventory <outputs…>');
}
