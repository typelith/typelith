// The first Lapis program of an empty cache takes minutes of its own: the macro program, std and Lapis. The tests of `lith watch` build one
// before they start, under the limit of a build, so that their waits are for the watch and its edits.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withLock } from '../../../../tools/lib/file-lock.mjs';
import { buildProgram } from './build-program.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

/** Files that start together do not each build it: the second waits, and then takes it from the cache. */
export function buildFirstLapis() {
  mkdirSync(join(root, 'out'), { recursive: true });
  withLock(join(root, 'out/first-lapis.lock'), () => {
    const dir = mkdtempSync(join(root, 'tests/lapis-probe/hot-first-'));
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({
        name: 'hot-first', type: 'module', dependencies: { "@lapisui/core": 'file:../../../packages/lapis' },
        lith: { macros: { '@lapisui/compiler': {} } },
      }));
      writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: '../tsconfig.trace.json', files: ['main.tsx'], include: [] }));
      writeFileSync(join(dir, 'main.tsx'), 'import { View } from "@lapisui/core";\nimport { renderNativeTest } from "@lapisui/core/native-test";\n' +
        'renderNativeTest(() => <View class="p-2"/>, {width: 120, height: 120}).frame();\n');
      buildProgram(['--project', join(dir, 'tsconfig.json'), '--jobs', '4', '--no-line-tables', '-o', join(dir, 'app')], { cwd: root });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
