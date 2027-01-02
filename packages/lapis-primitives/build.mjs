import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from '../lapis-compiler/dist/lapis-compiler/src/transform.js';
const { imports } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url)));
for (const targets of Object.values(imports)) {
  for (const key of Object.keys(targets)) {
    targets[key] = targets[key].replace('./src/', './').replace(/\.ts$/, key === 'types' ? '.d.ts' : '.js');
  }
}
writeFileSync(new URL('./dist/package.json', import.meta.url), JSON.stringify({ type: 'module', imports }));
// The parts are JSX: tsc checks them and writes the declarations (jsx: preserve), the Web transform writes the modules.
const src = fileURLToPath(new URL('./src', import.meta.url)), dist = fileURLToPath(new URL('./dist', import.meta.url));
for (const entry of readdirSync(src, { recursive: true })) {
  if (!entry.endsWith('.tsx')) continue;
  const file = join(src, entry), out = join(dist, entry.replace(/\.tsx$/, ''));
  const text = readFileSync(file, 'utf8');
  const { code } = transform({ file: relative(dist, file).replaceAll('\\', '/'), text });
  // A part without JSX passes through the transform unchanged. Use tsc's type-erased output.
  writeFileSync(out + '.js', code === text ? readFileSync(out + '.jsx') : code);
  rmSync(out + '.jsx', { force: true });
}
