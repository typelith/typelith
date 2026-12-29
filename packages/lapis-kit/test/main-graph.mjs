// Materialize the entire built ESM graph before importing any optional entry.
// Capture modules by URL as well as source (minifiers can erase package names).
import { registerHooks } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const modules = new Map();
const hook = registerHooks({ load(url, context, next) {
  const result = next(url, context);
  if (url.startsWith('file:')) modules.set(url, String(result.source));
  return result;
} });
const ui = await import('@lapisui/kit');
hook.deregister();
assert.equal(ui.Carousel, undefined);
assert.equal(ui.MaskedInput, undefined);
assert.equal(ui.qrCode, undefined);
assert.equal(ui.QrCode, undefined);
assert.ok(![...modules.keys()].some(url => /\/lapis-kit\/dist\/src\/qr(-code)?\.js$/.test(url)));
assert.ok([...modules.keys()].some(url => url.endsWith('/lapis-primitives/dist/components/index.js')));
assert.ok([...modules.keys()].some(url => url.endsWith('/lapis-kit/dist/src/index.js')));
const out = resolve(import.meta.dirname, '../../../out/lapis-kit');
mkdirSync(out,{recursive:true});
const graph = Array.from(modules, ([url,source])=>'// '+url+'\n'+source).join('\n');
writeFileSync(resolve(out,'main.graph.js'),graph);
console.log(modules.size,'modules,',Buffer.byteLength(graph),'bytes');
assert.doesNotMatch(graph,/embla-carousel|@maskito\/core/);
